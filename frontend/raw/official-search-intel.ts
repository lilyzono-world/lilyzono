export interface MangaAliasEntry {
  canonical: string;
  display: string;
  native?: string;
  aliases: readonly string[];
}

export interface TitleSuggestion {
  query: string;
  label: string;
  subtitle?: string;
  coverUrl?: string;
  reason: 'alias' | 'typo' | 'prefix' | 'live';
  score: number;
}

/** Strips Vietnamese diacritics, đ/Đ, punctuation, and extra whitespace for robust matching. */
export function normalizeSearchText(input: string): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/[đĐ]/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[-_:·/'"’!?.,()[\]+~*&]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Optimal string alignment (restricted Damerau-Levenshtein) supporting adjacent transpositions. */
export function damerauLevenshtein(a: string, b: string): number {
  const lenA = a.length;
  const lenB = b.length;
  if (lenA === 0) return lenB;
  if (lenB === 0) return lenA;

  const dp: number[][] = Array.from({ length: lenA + 1 }, (_, i) => {
    const row = new Array<number>(lenB + 1).fill(0);
    row[0] = i;
    return row;
  });
  for (let j = 0; j <= lenB; j++) dp[0][j] = j;

  for (let i = 1; i <= lenA; i++) {
    for (let j = 1; j <= lenB; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = best;
    }
  }
  return dp[lenA][lenB];
}

export const POPULAR_MANGA_LEXICON: readonly MangaAliasEntry[] = [
  {
    canonical: 'Sousou no Frieren',
    display: 'Frieren: Beyond Journey’s End',
    native: '葬送のフリーレン',
    aliases: ['frieren', 'phap su tien tang', 'tien tang frieren', 'frieren phap su', 'sousou no frieren'],
  },
  {
    canonical: 'One Piece',
    display: 'One Piece',
    native: 'ONE PIECE',
    aliases: ['op', 'dao hai tac', 'vua hai tac', 'one piece'],
  },
  {
    canonical: 'Jujutsu Kaisen',
    display: 'Jujutsu Kaisen',
    native: '呪術廻戦',
    aliases: ['jjk', 'chu thuat hoi chien', 'hoi chien chu thuat', 'chu thuat', 'jujutsu kaisen'],
  },
  {
    canonical: 'Kimetsu no Yaiba',
    display: 'Demon Slayer: Kimetsu no Yaiba',
    native: '鬼滅の刃',
    aliases: ['kny', 'thanh guom diet quy', 'luoi guom diet quy', 'demon slayer', 'kimetsu no yaiba'],
  },
  {
    canonical: 'Chainsaw Man',
    display: 'Chainsaw Man',
    native: 'チェンソーマン',
    aliases: ['csm', 'nguoi cua', 'tho san quy cua', 'chenso man', 'chainsaw man'],
  },
  {
    canonical: 'Dandadan',
    display: 'Dandadan',
    native: 'ダンダダン',
    aliases: ['ddd', 'dan da dan', 'dandadan'],
  },
  {
    canonical: 'Bocchi the Rock!',
    display: 'Bocchi the Rock!',
    native: 'ぼっち・ざ・ろっく！',
    aliases: ['btr', 'bocchi', 'co nang huong noi', 'bocchi the rock'],
  },
  {
    canonical: 'Spy x Family',
    display: 'SPY×FAMILY',
    native: 'SPY×FAMILY',
    aliases: ['sxf', 'gia dinh diep vien', 'spy family', 'spy x family'],
  },
  {
    canonical: 'Kusuriya no Hitorigoto',
    display: 'The Apothecary Diaries',
    native: '薬屋のひとりごと',
    aliases: ['duoc su tu su', 'nhat ky duoc su', 'maomao', 'apothecary diaries', 'kusuriya no hitorigoto'],
  },
  {
    canonical: '[Oshi no Ko]',
    display: 'Oshi no Ko',
    native: '【推しの子】',
    aliases: ['onK', 'dua con cua than tuong', 'than tuong', 'oshi no ko'],
  },
  {
    canonical: 'Kaijuu 8-gou',
    display: 'Kaiju No. 8',
    native: '怪獣８号',
    aliases: ['kn8', 'kaiju 8', 'kaiju no 8', 'quai vat so 8', 'kaijuu 8 gou'],
  },
  {
    canonical: 'Shingeki no Kyojin',
    display: 'Attack on Titan',
    native: '進撃の巨人',
    aliases: ['aot', 'snk', 'attack on titan', 'dai chien titan', 'tien cong nguoi khong lo', 'nguoi khong lo'],
  },
  {
    canonical: 'Boku no Hero Academia',
    display: 'My Hero Academia',
    native: '僕のヒーローアカデミア',
    aliases: ['mha', 'bnha', 'hoc vien anh hung', 'hoc vien sieu anh hung', 'my hero academia', 'boku no hero'],
  },
  {
    canonical: 'Meitantei Conan',
    display: 'Case Closed (Detective Conan)',
    native: '名探偵コナン',
    aliases: ['conan', 'tham tu lung danh conan', 'tham tu conan', 'detective conan', 'meitantei conan'],
  },
  {
    canonical: 'Dragon Ball',
    display: 'Dragon Ball',
    native: 'ドラゴンボール',
    aliases: ['dbz', 'dbs', '7 vien ngoc rong', 'bay vien ngoc rong', 'ngoc rong', 'dragon ball', 'dragon ball super'],
  },
  {
    canonical: 'Naruto',
    display: 'Naruto',
    native: 'NARUTO -ナルト-',
    aliases: ['cuu vi ho ly', 'naruto shippuden', 'naruto'],
  },
  {
    canonical: 'Bleach',
    display: 'Bleach',
    native: 'BLEACH',
    aliases: ['su mang than chet', 'tu than bleach', 'bleach'],
  },
  {
    canonical: 'Hunter x Hunter',
    display: 'Hunter × Hunter',
    native: 'HUNTER×HUNTER',
    aliases: ['hxh', 'tho san', 'tho san x tho san', 'hunter x hunter'],
  },
  {
    canonical: 'Hagane no Renkinjutsushi',
    display: 'Fullmetal Alchemist',
    native: '鋼の錬金術師',
    aliases: ['fma', 'fmab', 'gia kim thuat su', 'cang kim thuat su', 'fullmetal alchemist'],
  },
  {
    canonical: 'Death Note',
    display: 'Death Note',
    native: 'DEATH NOTE',
    aliases: ['dn', 'quyen so thien menh', 'so tu than', 'death note'],
  },
  {
    canonical: 'One-Punch Man',
    display: 'One-Punch Man',
    native: 'ワンパンマン',
    aliases: ['opm', 'dam phat chet luon', 'thanh saitama', 'saitama', 'one punch man'],
  },
  {
    canonical: 'Berserk',
    display: 'Berserk',
    native: 'ベルセルク',
    aliases: ['chien binh den', 'ki si den', 'berserk'],
  },
  {
    canonical: 'Vagabond',
    display: 'Vagabond',
    native: 'バガボンド',
    aliases: ['lang khach', 'miyamoto musashi', 'vagabond'],
  },
  {
    canonical: 'Vinland Saga',
    display: 'Vinland Saga',
    native: 'ヴィンランド・サガ',
    aliases: ['ban anh hung ca vinland', 'vung dat vinland', 'vinland saga'],
  },
  {
    canonical: 'Monster',
    display: 'Monster',
    native: 'MONSTER',
    aliases: ['quai vat monster', 'monster'],
  },
  {
    canonical: 'Kingdom',
    display: 'Kingdom',
    native: 'キングダム',
    aliases: ['vuong gia thien ha', 'kingdom'],
  },
  {
    canonical: 'Slam Dunk',
    display: 'Slam Dunk',
    native: 'SLAM DUNK',
    aliases: ['cao thu bong ro', 'sakuragi', 'slam dunk'],
  },
  {
    canonical: 'Haikyuu!!',
    display: 'Haikyu!!',
    native: 'ハイキュー!!',
    aliases: ['hq', 'vua bong chuyen', 'chang lun bong chuyen', 'haikyu', 'haikyuu'],
  },
  {
    canonical: 'Blue Lock',
    display: 'Blue Lock',
    native: 'ブルーロック',
    aliases: ['bl', 'tien dao so 1', 'khoa xanh', 'blue lock'],
  },
  {
    canonical: 'Ao no Hako',
    display: 'Blue Box',
    native: 'アオのハコ',
    aliases: ['hop xanh', 'blue box', 'ao no hako'],
  },
  {
    canonical: 'SAKAMOTO DAYS',
    display: 'Sakamoto Days',
    native: 'SAKAMOTO DAYS',
    aliases: ['ngay cua sakamoto', 'sat thu ve huu', 'sakamoto days', 'sakamoto'],
  },
  {
    canonical: 'Kagurabachi',
    display: 'Kagurabachi',
    native: 'カグラバチ',
    aliases: ['kagura bachi', 'than kiem ca vang', 'kagurabachi'],
  },
  {
    canonical: 'Gachiakuta',
    display: 'Gachiakuta',
    native: 'ガチアクタ',
    aliases: ['vuc tham rac', 'gachiakuta'],
  },
  {
    canonical: 'Tongari Boushi no Atelier',
    display: 'Witch Hat Atelier',
    native: 'とんがり帽子のアトリエ',
    aliases: ['xuong mu phu thuy', 'tiem mu phu thuy', 'witch hat atelier', 'tongari boushi'],
  },
  {
    canonical: 'Dungeon Meshi',
    display: 'Delicious in Dungeon',
    native: 'ダンジョン飯',
    aliases: ['my vi ham nguc', 'bua an ham nguc', 'delicious in dungeon', 'dungeon meshi'],
  },
  {
    canonical: 'Kaguya-sama wa Kokurasetai',
    display: 'Kaguya-sama: Love is War',
    native: 'かぐや様は告らせたい',
    aliases: ['cuoc chien to tinh', 'kaguya sama', 'love is war', 'kaguya'],
  },
  {
    canonical: 'Horimiya',
    display: 'Horimiya',
    native: 'ホリミヤ',
    aliases: ['hori san to miyamura kun', 'horimiya'],
  },
  {
    canonical: 'Sono Bisque Doll wa Koi wo Suru',
    display: 'My Dress-Up Darling',
    native: 'その着せ替え人形は恋をする',
    aliases: ['co nang thich cosplay', 'bup be thay do biet yeu', 'my dress up darling', 'bisque doll', 'marin'],
  },
  {
    canonical: 'Komi-san wa, Komyushou desu.',
    display: 'Komi Can’t Communicate',
    native: '古見さんは、コミュ症です。',
    aliases: ['co nang komi khong the giao tiep', 'komi san', 'komi cant communicate'],
  },
  {
    canonical: 'Grand Blue',
    display: 'Grand Blue Dreaming',
    native: 'ぐらんぶる',
    aliases: ['bien xanh tham', 'grand blue'],
  },
  {
    canonical: 'Mob Psycho 100',
    display: 'Mob Psycho 100',
    native: 'モブサイコ100',
    aliases: ['cau be sieu nang luc', 'mob psycho', 'mob psycho 100'],
  },
  {
    canonical: 'Dr. STONE',
    display: 'Dr. STONE',
    native: 'Dr.STONE',
    aliases: ['tien si da', 'dr stone'],
  },
  {
    canonical: 'Black Clover',
    display: 'Black Clover',
    native: 'ブラッククローバー',
    aliases: ['bc', 'the gioi phep thuat', 'co ba la den', 'black clover'],
  },
  {
    canonical: 'Tokyo Ghoul',
    display: 'Tokyo Ghoul',
    native: '東京喰種トーキョーグール',
    aliases: ['tg', 'nga quy vung tokyo', 'tokyo ghoul'],
  },
  {
    canonical: 'Tokyo卍Revengers',
    display: 'Tokyo Revengers',
    native: '東京卍リベンジャーズ',
    aliases: ['tr', 'bat luong tokyo', 'tokyo revengers'],
  },
  {
    canonical: 'Gintama',
    display: 'Gintama',
    native: '銀魂',
    aliases: ['linh hon bac', 'gintama'],
  },
  {
    canonical: 'JoJo no Kimyou na Bouken',
    display: 'JoJo’s Bizarre Adventure',
    native: 'ジョジョの奇妙な冒険',
    aliases: ['jjba', 'jojo', 'cuoc phieu luu bi an cua jojo', 'steel ball run'],
  },
  {
    canonical: 'Na Honjaman Level Up',
    display: 'Solo Leveling',
    native: '나 혼자만 레벨업',
    aliases: ['sl', 'toi thang cap mot minh', 'thang cap mot minh', 'solo leveling'],
  },
  {
    canonical: 'Jeonjijeok Dokja Sijeom',
    display: 'Omniscient Reader',
    native: '전지적 독자 시점',
    aliases: ['orv', 'toan tri doc gia', 'doc gia toan tri', 'omniscient reader', 'omniscient readers viewpoint'],
  },
  {
    canonical: 'Sinui Tap',
    display: 'Tower of God',
    native: '신의 탑',
    aliases: ['tog', 'toa thap cua chua', 'thap than', 'tower of god'],
  },
  {
    canonical: 'Doraemon',
    display: 'Doraemon',
    native: 'ドラえもん',
    aliases: ['chu meo may den tu tuong lai', 'do re mon', 'doremon', 'doraemon'],
  },
  {
    canonical: 'Crayon Shin-chan',
    display: 'Crayon Shin-chan',
    native: 'クレヨンしんちゃん',
    aliases: ['shin cau be but chi', 'cau be but chi', 'crayon shin chan'],
  },
  {
    canonical: 'InuYasha',
    display: 'Inuyasha',
    native: '犬夜叉',
    aliases: ['khuyen da xoa', 'inuyasha'],
  },
  {
    canonical: 'Fairy Tail',
    display: 'Fairy Tail',
    native: 'FAIRY TAIL',
    aliases: ['ft', 'hoi phap su', 'duoi tien', 'fairy tail'],
  },
  {
    canonical: 'Rurouni Kenshin: Meiji Kenkaku Romantan',
    display: 'Rurouni Kenshin',
    native: 'るろうに剣心―明治剣客浪漫譚―',
    aliases: ['lang khach kenshin', 'kenshin', 'rurouni kenshin'],
  },
  {
    canonical: 'Yu☆Gi☆Oh!',
    display: 'Yu-Gi-Oh!',
    native: '遊☆戯☆王',
    aliases: ['yugioh', 'vua tro choi', 'yu gi oh'],
  },
  {
    canonical: 'Yotsuba to!',
    display: 'Yotsuba&!',
    native: 'よつばと！',
    aliases: ['co be co 4 la', 'yotsuba', 'yotsuba to'],
  },
  {
    canonical: 'Made in Abyss',
    display: 'Made in Abyss',
    native: 'メイドインアビス',
    aliases: ['mia', 'vuc tham bi an', 'made in abyss'],
  },
  {
    canonical: 'Oyasumi Punpun',
    display: 'Goodnight Punpun',
    native: 'おやすみプンプン',
    aliases: ['chuc ngu ngon punpun', 'punpun', 'goodnight punpun', 'oyasumi punpun'],
  },
  {
    canonical: '20th Century Boys',
    display: '20th Century Boys',
    native: '20世紀少年',
    aliases: ['nhung chang trai the ky 20', '20th century boys'],
  },
  {
    canonical: 'PLUTO',
    display: 'PLUTO',
    native: 'PLUTO',
    aliases: ['pluto'],
  },
  {
    canonical: 'AKIRA',
    display: 'AKIRA',
    native: 'AKIRA',
    aliases: ['akira'],
  },
  {
    canonical: 'NANA',
    display: 'NANA',
    native: 'NANA',
    aliases: ['nana'],
  },
  {
    canonical: 'Fruits Basket',
    display: 'Fruits Basket',
    native: 'フルーツバスケット',
    aliases: ['gio trai cay', 'hoa qua trang ram', 'fruits basket'],
  },
  {
    canonical: 'WIND BREAKER',
    display: 'WIND BREAKER',
    native: 'WIND BREAKER',
    aliases: ['ke pha gio', 'wind breaker', 'windbreaker'],
  },
  {
    canonical: 'Ruridragon',
    display: 'RuriDragon',
    native: 'ルリドラゴン',
    aliases: ['ruri dragon', 'ruri rong', 'ruridragon'],
  },
  {
    canonical: 'Shuumatsu no Valkyrie',
    display: 'Record of Ragnarok',
    native: '終末のワルキューレ',
    aliases: ['ror', 'dai chien nhan than', 'record of ragnarok', 'shuumatsu no valkyrie'],
  },
  {
    canonical: 'Ansatsu Kyoushitsu',
    display: 'Assassination Classroom',
    native: '暗殺教室',
    aliases: ['lop hoc am sat', 'thay giao koro', 'assassination classroom', 'ansatsu kyoushitsu'],
  },
  {
    canonical: 'Yakusoku no Neverland',
    display: 'The Promised Neverland',
    native: '約束のネバーランド',
    aliases: ['tpn', 'mien dat hua', 'promised neverland', 'yakusoku no neverland'],
  },
  {
    canonical: 'Mushoku Tensei: Isekai Ittara Honki Dasu',
    display: 'Mushoku Tensei: Jobless Reincarnation',
    native: '無職転生 ～異世界行ったら本気だす～',
    aliases: ['that nghiep chuyen sinh', 'mushoku tensei', 'jobless reincarnation'],
  },
  {
    canonical: 'Tensei shitara Slime Datta Ken',
    display: 'That Time I Got Reincarnated as a Slime',
    native: '転生したらスライムだった件',
    aliases: ['tensura', 'chuyen sinh thanh slime', 'rimuru', 'tensei shitara slime'],
  },
  {
    canonical: 'Ao Ashi',
    display: 'Aoashi',
    native: 'アオアシ',
    aliases: ['ao ashi', 'aoashi'],
  },
  {
    canonical: 'Kaoru Hana wa Rin to Saku',
    display: 'The Fragrant Flower Blooms With Dignity',
    native: '薫る花は凛と咲く',
    aliases: ['hoa thom kieu hanh', 'kaoru hana', 'fragrant flower blooms with dignity'],
  },
  {
    canonical: 'Akane-banashi',
    display: 'Akane-banashi',
    native: 'あかね噺',
    aliases: ['akane banashi', 'chuyen ke akane'],
  },
  {
    canonical: 'Mairimashita! Iruma-kun',
    display: 'Welcome to Demon School! Iruma-kun',
    native: '魔入りました！入間くん',
    aliases: ['iruma gia nhap ma gioi', 'iruma kun', 'mairimashita iruma'],
  },
  {
    canonical: 'Shangri-La Frontier',
    display: 'Shangri-La Frontier',
    native: 'シャングリラ・フロンティア',
    aliases: ['slfr', 'thu thach game rac', 'shangri la frontier', 'shangrila frontier'],
  },
  {
    canonical: 'Kimi ni Todoke',
    display: 'Kimi ni Todoke: From Me to You',
    native: '君に届け',
    aliases: ['gui toi ban', 'kimi ni todoke'],
  },
  {
    canonical: 'Chi.: Chikyuu no Undou ni Tsuite',
    display: 'Orb: On the Movements of the Earth',
    native: 'チ。―地球の運動について―',
    aliases: ['dia cau chuyen dong', 'orb on the movements of the earth', 'chikyuu no undou'],
  },
  {
    canonical: 'Look Back',
    display: 'Look Back',
    native: 'ルックバック',
    aliases: ['ngoi lai phia sau', 'look back'],
  },
  {
    canonical: 'Goodbye, Eri',
    display: 'Goodbye, Eri',
    native: 'さよなら絵梨',
    aliases: ['tam biet eri', 'sayonara eri', 'goodbye eri'],
  },
];

function maxTypoDistance(length: number): number {
  if (length <= 3) return 0;
  if (length <= 5) return 1;
  if (length <= 10) return 2;
  return 3;
}

function similarityScore(query: string, candidate: string): number {
  if (!query || !candidate) return 0;
  const distance = damerauLevenshtein(query, candidate);
  const limit = maxTypoDistance(Math.max(query.length, candidate.length));
  if (distance === 0) return 1;
  if (distance > limit) return 0;
  const maxLen = Math.max(query.length, candidate.length);
  const sim = 1 - distance / maxLen;
  return sim >= 0.62 ? sim : 0;
}

function buildEntrySearchKeys(entry: MangaAliasEntry): Array<{ norm: string; isAlias: boolean }> {
  const seen = new Set<string>();
  const out: Array<{ norm: string; isAlias: boolean }> = [];
  const push = (raw: string, isAlias: boolean): void => {
    const norm = normalizeSearchText(raw);
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    out.push({ norm, isAlias });
  };
  push(entry.canonical, false);
  push(entry.display, false);
  for (const alias of entry.aliases) push(alias, true);
  return out;
}

const INDEXED_LEXICON = POPULAR_MANGA_LEXICON.map(entry => ({
  entry,
  canonicalNorm: normalizeSearchText(entry.canonical),
  displayNorm: normalizeSearchText(entry.display),
  keys: buildEntrySearchKeys(entry),
}));

/** Matches Vietnamese titles, acronyms, prefixes, and fuzzy typos against the local manga lexicon. */
export function resolveLocalTitleSuggestions(
  rawQuery: string,
  limit = 6,
): { exactAlias?: TitleSuggestion; hasPrefixMatch: boolean; suggestions: TitleSuggestion[] } {
  const q = normalizeSearchText(rawQuery);
  if (q.length < 2) return { hasPrefixMatch: false, suggestions: [] };

  let exactAlias: TitleSuggestion | undefined;
  let hasPrefixMatch = false;
  const byCanonical = new Map<string, TitleSuggestion>();
  const qTokens = q.split(' ').filter(Boolean);

  for (const indexed of INDEXED_LEXICON) {
    const { entry, canonicalNorm, displayNorm, keys } = indexed;
    let bestReason: TitleSuggestion['reason'] | null = null;
    let bestScore = 0;

    for (const key of keys) {
      if (key.norm === q) {
        bestReason = canonicalNorm.includes(q) || displayNorm.includes(q) ? 'prefix' : 'alias';
        bestScore = 1.0;
        hasPrefixMatch = true;
        if (!canonicalNorm.includes(q) && !displayNorm.includes(q)) {
          exactAlias = {
            query: entry.canonical,
            label: entry.display,
            subtitle: entry.native,
            reason: 'alias',
            score: 1.0,
          };
        }
        break;
      }
      if (key.norm.startsWith(q) || (q.length >= 4 && key.norm.includes(q))) {
        hasPrefixMatch = true;
        const prefixScore = key.norm.startsWith(q) ? 0.94 : 0.86;
        const candidateReason: TitleSuggestion['reason'] = key.isAlias ? 'alias' : 'prefix';
        if (prefixScore > bestScore) {
          bestScore = prefixScore;
          bestReason = candidateReason;
        }
      } else {
        // Full-phrase fuzzy check
        const sim = similarityScore(q, key.norm);
        if (sim > bestScore) {
          bestScore = sim;
          bestReason = key.isAlias ? 'alias' : 'typo';
        }
        // Single-word / primary token fuzzy check (e.g. "Freren" -> "Frieren")
        if (qTokens.length === 1 && q.length >= 4) {
          for (const token of key.norm.split(' ')) {
            if (token.length < 4) continue;
            const tokSim = similarityScore(q, token);
            if (tokSim > bestScore) {
              bestScore = tokSim;
              bestReason = 'typo';
            }
          }
        }
      }
    }

    if (bestReason && bestScore >= 0.62) {
      const existing = byCanonical.get(entry.canonical);
      if (!existing || bestScore > existing.score) {
        byCanonical.set(entry.canonical, {
          query: entry.canonical,
          label: entry.display,
          subtitle: entry.native,
          reason: bestReason,
          score: bestScore,
        });
      }
    }
  }

  const suggestions = Array.from(byCanonical.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  return { exactAlias, hasPrefixMatch, suggestions };
}

/** Returns a high-confidence canonical query correction for aliases or obvious typos. */
export function suggestCorrectedQuery(rawQuery: string): TitleSuggestion | null {
  const q = normalizeSearchText(rawQuery);
  if (q.length < 2) return null;
  const { exactAlias, hasPrefixMatch, suggestions } = resolveLocalTitleSuggestions(rawQuery, 4);
  if (exactAlias && normalizeSearchText(exactAlias.query) !== q) {
    return exactAlias;
  }
  if (hasPrefixMatch) return null;
  const top = suggestions[0];
  if (top && top.score >= 0.72 && normalizeSearchText(top.query) !== q) {
    return top;
  }
  return null;
}

/** Produces relaxed prefix/token fallback queries when strict AniList search yields 0 results. */
export function buildRelaxedSearchTerms(rawQuery: string): string[] {
  const clean = normalizeSearchText(rawQuery);
  if (!clean) return [];
  const terms: string[] = [];
  const tokens = clean.split(' ').filter(t => t.length >= 3);
  if (tokens.length >= 2) {
    terms.push(tokens.slice(0, 2).join(' '));
  }
  const longest = tokens.slice().sort((a, b) => b.length - a.length)[0];
  if (longest && longest.length >= 5) {
    terms.push(longest.slice(0, longest.length - 1));
    if (longest.length >= 6) terms.push(longest.slice(0, Math.max(4, longest.length - 2)));
  }
  return Array.from(new Set(terms.filter(t => t !== clean)));
}
