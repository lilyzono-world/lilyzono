//! A smaller mixture-of-experts model, put together from a published GGUF while it downloads.
//!
//! Each layer of such a model holds many experts and picks a few for every token. A model used
//! for one task leaves many of them idle. [`Cut`] reads like the file without those experts: the
//! header is changed in place, and only the bytes of the experts that stay are asked for.
//! Nothing is computed again, so every number in the result is one of the published file.

use crate::packs::Source;
use std::{
    io::{self, Read},
    ops::Range,
};

/// Bytes between two wanted parts that are read and dropped rather than asked for anew.
const GAP: u64 = 2_500_000;
const ALIGNMENT: u64 = 32;

/// Which experts of a published model stay.
pub struct Experts {
    /// Length of everything before the tensors in the published file.
    pub header: u64,
    /// One line for each layer: 128 bits as hexadecimal, expert 0 in the lowest bit.
    pub keep: &'static str,
}

/// `bytes` of the published file at `from` stand at `at` in the smaller one.
#[derive(Debug, Clone, PartialEq)]
struct Piece {
    at: u64,
    from: u64,
    bytes: u64,
}

pub struct Cut<'a> {
    source: &'a dyn Source,
    header: Vec<u8>,
    pieces: Vec<Piece>,
}

/// Reads the header of a GGUF file from front to back.
struct Header<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Header<'a> {
    fn take(&mut self, count: usize) -> Result<&'a [u8], String> {
        let end = self.at.checked_add(count);
        let found = end.and_then(|end| self.bytes.get(self.at..end));
        self.at += count;
        found.ok_or_else(|| "The GGUF header is cut short".to_string())
    }

    fn u32(&mut self) -> Result<u32, String> {
        let bytes = self.take(4)?;
        Ok(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
    }

    fn u64(&mut self) -> Result<u64, String> {
        let (low, high) = (self.u32()?, self.u32()?);
        Ok(u64::from(low) | u64::from(high) << 32)
    }

    fn text(&mut self) -> Result<&'a str, String> {
        let count = self.u64()? as usize;
        std::str::from_utf8(self.take(count)?).map_err(|e| e.to_string())
    }

    fn skip_value(&mut self, kind: u32) -> Result<(), String> {
        let bytes = match kind {
            0 | 1 | 7 => 1,
            2 | 3 => 2,
            4..=6 => 4,
            10..=12 => 8,
            8 => self.u64()? as usize,
            9 => {
                let (kind, count) = (self.u32()?, self.u64()?);
                for _ in 0..count {
                    self.skip_value(kind)?;
                }
                0
            }
            _ => return Err(format!("Unknown GGUF value type {kind}")),
        };
        self.take(bytes).map(|_| ())
    }
}

struct Tensor {
    /// The layer, for a tensor that has a part for every expert.
    layer: Option<usize>,
    /// Where the header holds its last dimension and its offset.
    last_dimension: usize,
    offset_at: usize,
    offset: u64,
}

/// The layer of `blk.7.ffn_down_exps.weight` and the like.
fn expert_layer(name: &str) -> Option<usize> {
    let (layer, part) = name.strip_prefix("blk.")?.split_once('.')?;
    let by_expert = part.contains("_exps.") || part == "ffn_gate_inp.weight";
    by_expert.then(|| layer.parse().ok())?
}

impl<'a> Cut<'a> {
    pub fn new(source: &'a dyn Source, url: &str, experts: &Experts) -> Result<Cut<'a>, String> {
        let keep = (experts.keep.lines())
            .map(|line| u128::from_str_radix(line.trim(), 16))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        let count = keep.first().map_or(0, |layer| layer.count_ones());
        if count == 0 || keep.iter().any(|layer| layer.count_ones() != count) {
            return Err("Every layer has to keep the same number of experts".into());
        }
        let mut header = Vec::new();
        (source.range(url, 0, experts.header)?)
            .read_to_end(&mut header)
            .map_err(|e| e.to_string())?;
        let end = source.len(url)?;

        let mut reader = Header {
            bytes: &header,
            at: 0,
        };
        if reader.take(4)? != b"GGUF" {
            return Err(format!("{url} is not a GGUF file"));
        }
        reader.u32()?;
        let (tensors, values) = (reader.u64()?, reader.u64()?);
        let mut patches: Vec<(usize, Vec<u8>)> = Vec::new();
        for _ in 0..values {
            let key = reader.text()?;
            let kind = reader.u32()?;
            if key.ends_with(".expert_count") {
                patches.push((reader.at, count.to_le_bytes().to_vec()));
            }
            reader.skip_value(kind)?;
        }
        let tensors = (0..tensors)
            .map(|_| {
                let layer = expert_layer(reader.text()?);
                let dimensions = reader.u32()? as usize;
                let last_dimension = reader.at + 8 * dimensions.saturating_sub(1);
                reader.take(8 * dimensions + 4)?;
                let offset_at = reader.at;
                let offset = reader.u64()?;
                Ok(Tensor {
                    layer,
                    last_dimension,
                    offset_at,
                    offset,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;

        let mut pieces = Vec::new();
        let mut at = experts.header;
        for (i, tensor) in tensors.iter().enumerate() {
            let next = tensors
                .get(i + 1)
                .map_or(end - experts.header, |next| next.offset);
            let bytes = (next.checked_sub(tensor.offset))
                .ok_or("The tensors of the GGUF file are out of order")?;
            let from = experts.header + tensor.offset;
            patches.push((
                tensor.offset_at,
                (at - experts.header).to_le_bytes().to_vec(),
            ));
            let Some(layer) = tensor.layer else {
                pieces.push(Piece { at, from, bytes });
                at += bytes;
                continue;
            };
            let kept = keep.get(layer).ok_or("A layer has no list of experts")?;
            patches.push((
                tensor.last_dimension,
                u64::from(count).to_le_bytes().to_vec(),
            ));
            let one = bytes / 128;
            for expert in (0..128).filter(|expert| kept >> expert & 1 == 1) {
                pieces.push(Piece {
                    at,
                    from: from + one * expert,
                    bytes: one,
                });
                at += one;
            }
            if !at.is_multiple_of(ALIGNMENT) || one * 128 != bytes {
                return Err("The experts cannot be taken apart".into());
            }
        }
        for (at, value) in patches {
            header[at..at + value.len()].copy_from_slice(&value);
        }
        Ok(Cut {
            source,
            header,
            pieces,
        })
    }

    fn bytes(&self) -> u64 {
        (self.pieces.last()).map_or(self.header.len() as u64, |last| last.at + last.bytes)
    }

    /// What to ask for in one go from piece `first` on, starting `skip` bytes into it.
    fn span(&self, first: usize, skip: u64) -> Range<u64> {
        let start = self.pieces[first].from + skip;
        let mut end = self.pieces[first].from + self.pieces[first].bytes;
        for piece in &self.pieces[first + 1..] {
            if piece.from < end || piece.from - end > GAP {
                break;
            }
            end = piece.from + piece.bytes;
        }
        start..end
    }
}

impl Source for Cut<'_> {
    fn len(&self, _url: &str) -> Result<u64, String> {
        Ok(self.bytes())
    }

    fn range(&self, url: &str, start: u64, count: u64) -> Result<Box<dyn Read + '_>, String> {
        Ok(Box::new(Pieces {
            cut: self,
            url: url.to_string(),
            at: start,
            end: start + count,
            open: None,
        }))
    }
}

/// Reads `at..end` of the smaller file.
struct Pieces<'a> {
    cut: &'a Cut<'a>,
    url: String,
    at: u64,
    end: u64,
    /// The answer being read, and which bytes of the published file are still in it.
    open: Option<(Box<dyn Read + 'a>, Range<u64>)>,
}

impl Read for Pieces<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let room = buffer.len().min((self.end - self.at) as usize);
        let read = if let Some(header) = self.cut.header.get(self.at as usize..)
            && !header.is_empty()
        {
            (&header[..header.len().min(room)]).read(buffer)?
        } else {
            let pieces = &self.cut.pieces;
            let i = pieces.partition_point(|piece| piece.at + piece.bytes <= self.at);
            let Some(piece) = pieces.get(i).filter(|_| room > 0) else {
                return Ok(0);
            };
            let skip = self.at - piece.at;
            let from = piece.from + skip;
            let wanted = !matches!(&self.open, Some((_, left)) if left.contains(&from));
            if wanted {
                let span = self.cut.span(i, skip);
                let body = (self.cut.source)
                    .range(&self.url, span.start, span.end - span.start)
                    .map_err(io::Error::other)?;
                self.open = Some((body, span));
            }
            let Some((body, left)) = &mut self.open else {
                return Ok(0);
            };
            left.start += io::copy(&mut body.take(from - left.start), &mut io::sink())?;
            let room = room.min((piece.bytes - skip) as usize);
            let read = body.read(&mut buffer[..room])?;
            left.start += read as u64;
            read
        };
        self.at += read as u64;
        Ok(read)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct Memory {
        file: Vec<u8>,
        asked: RefCell<Vec<(u64, u64)>>,
    }

    impl Source for Memory {
        fn len(&self, _url: &str) -> Result<u64, String> {
            Ok(self.file.len() as u64)
        }

        fn range(&self, _url: &str, start: u64, count: u64) -> Result<Box<dyn Read + '_>, String> {
            self.asked.borrow_mut().push((start, count));
            let bytes = &self.file[start as usize..(start + count) as usize];
            Ok(Box::new(io::Cursor::new(bytes)))
        }
    }

    fn text(out: &mut Vec<u8>, text: &str) {
        out.extend((text.len() as u64).to_le_bytes());
        out.extend(text.as_bytes());
    }

    /// A model of two layers; every expert is filled with its own number.
    fn model(experts: &[u8], one: usize) -> (Vec<u8>, u64) {
        let mut out = b"GGUF".to_vec();
        out.extend(3u32.to_le_bytes());
        out.extend(5u64.to_le_bytes());
        out.extend(2u64.to_le_bytes());
        text(&mut out, "tokens");
        out.extend([9, 0, 0, 0, 8, 0, 0, 0]);
        out.extend(2u64.to_le_bytes());
        text(&mut out, "một");
        text(&mut out, "hai");
        text(&mut out, "test.expert_count");
        out.extend([4, 0, 0, 0]);
        out.extend((experts.len() as u32).to_le_bytes());
        let (mut data, count) = (Vec::new(), experts.len() as u64);
        let mut tensor = |name: &str, dimensions: &[u64], bytes: Vec<u8>| {
            text(&mut out, name);
            out.extend((dimensions.len() as u32).to_le_bytes());
            for dimension in dimensions {
                out.extend(dimension.to_le_bytes());
            }
            out.extend([0; 4]);
            out.extend((data.len() as u64).to_le_bytes());
            data.extend(bytes);
        };
        let parts = |one: usize| -> Vec<u8> {
            (experts.iter())
                .flat_map(|expert| vec![*expert; one])
                .collect()
        };
        tensor("token_embd.weight", &[8, 8], vec![200; 64]);
        tensor("blk.0.ffn_down_exps.weight", &[8, 4, count], parts(one));
        tensor("blk.0.ffn_gate_inp.weight", &[8, count], parts(32));
        tensor("blk.1.ffn_down_exps.weight", &[8, 4, count], parts(one));
        tensor("output_norm.weight", &[8], vec![201; 32]);
        out.resize(out.len().next_multiple_of(32), 0);
        let header = out.len() as u64;
        out.extend(data);
        (out, header)
    }

    const KEEP: &str = "80000000000000000000000000000009\n0000000000000000000000000000000e\n";

    fn all(cut: &Cut, start: u64) -> Vec<u8> {
        let mut out = Vec::new();
        let count = cut.bytes() - start;
        let mut reader = cut.range("", start, count).unwrap();
        reader.read_to_end(&mut out).unwrap();
        out
    }

    #[test]
    fn the_cut_file_holds_the_experts_that_stay() {
        let experts: Vec<u8> = (0..128).collect();
        let (file, header) = model(&experts, 64);
        let source = Memory {
            file,
            asked: RefCell::default(),
        };
        let cut = Cut::new(&source, "", &Experts { header, keep: KEEP }).unwrap();
        let out = all(&cut, 0);
        let (first, _) = model(&[0, 3, 127], 64);
        let (second, _) = model(&[1, 2, 3], 64);
        let layer = first.len() - 32 - 3 * 64;
        assert_eq!(out[..layer], first[..layer], "header and layer 0");
        assert_eq!(out[layer..], second[layer..], "layer 1 and the rest");
        for start in [1, header - 1, header + 65, header + 300] {
            assert_eq!(all(&cut, start), out[start as usize..], "from byte {start}");
        }
    }

    #[test]
    fn experts_far_apart_are_asked_for_one_by_one() {
        let experts: Vec<u8> = (0..128).collect();
        let (file, header) = model(&experts, 100_000);
        let source = Memory {
            file,
            asked: RefCell::default(),
        };
        let cut = Cut::new(&source, "", &Experts { header, keep: KEEP }).unwrap();
        source.asked.borrow_mut().clear();
        let out = all(&cut, 0);
        assert_eq!(out.len() as u64, cut.bytes());
        let asked = source.asked.borrow();
        // Experts 0 to 3, then 127 with what follows up to layer 1's last, then the end.
        assert_eq!(asked.len(), 3, "{asked:?}");
        assert!(asked.iter().map(|(_, count)| count).sum::<u64>() < 1_500_000);
    }

    #[test]
    fn a_list_that_does_not_fit_is_refused() {
        let experts: Vec<u8> = (0..128).collect();
        let (file, header) = model(&experts, 64);
        let source = Memory {
            file,
            asked: RefCell::default(),
        };
        for keep in ["", "f\n7\n", "f\n", "x\n"] {
            assert!(
                Cut::new(&source, "", &Experts { header, keep }).is_err(),
                "{keep}"
            );
        }
        let short = Experts {
            header: 60,
            keep: KEEP,
        };
        assert!(Cut::new(&source, "", &short).is_err());
    }
}
