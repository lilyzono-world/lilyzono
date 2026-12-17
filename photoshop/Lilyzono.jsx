#target photoshop

(function () {
    var productName = "Lilyzono for Photoshop 1.1";
    var folder = new File($.fileName).parent;
    var bridge = new File(folder.fsName + "/lilyzono-web.exe");
    var dialog = new Window("dialog", productName);
    dialog.alignChildren = "fill";
    var nativePanel = dialog.add("panel", undefined, "Xử lý trong Photoshop");
    nativePanel.alignChildren = "fill";
    var scriptFile;
    var chooseScript = nativePanel.add("button", undefined, "Tải bản dịch…");
    var scriptName = nativePanel.add("statictext", undefined, "Chưa chọn bản dịch", { truncate: "middle" });
    scriptName.characters = 38;
    var options = nativePanel.add("group");
    options.add("statictext", undefined, "Ngôn ngữ");
    var language = options.add("dropdownlist", undefined, ["Tiếng Anh", "Tiếng Việt"]);
    language.selection = 0;
    var order = options.add("dropdownlist", undefined, ["Phải sang trái", "Trái sang phải"]);
    order.selection = 0;
    var batch = nativePanel.add("checkbox", undefined, "Áp dụng cho các tài liệu đang mở");
    var nativeActions = nativePanel.add("group");
    var clean = nativeActions.add("button", undefined, "Xóa chữ");
    var fonts = nativeActions.add("button", undefined, "Font khung thoại…");
    var typeset = nativeActions.add("button", undefined, "Typeset truyện");
    clean.enabled = app.documents.length > 0;
    fonts.enabled = false;
    typeset.enabled = false;
    chooseScript.onClick = function () {
        var file = File.openDialog("Chọn bản dịch TXT, DOCX hoặc XLSX");
        if (!file) return;
        if (!/\.(txt|docx|xlsx)$/i.test(file.name) || !file.length || file.length > 2 * 1024 * 1024) {
            alert("Chọn bản dịch TXT, DOCX hoặc XLSX có nội dung và tối đa 2 MB.");
            return;
        }
        scriptFile = file;
        scriptName.text = file.displayName || file.name;
        fonts.enabled = typeset.enabled = app.documents.length > 0;
    };
    clean.onClick = function () { dialog.close(8); };
    fonts.onClick = function () { dialog.close(10); };
    typeset.onClick = function () { dialog.close(9); };
    var browserPanel = dialog.add("panel", undefined, "Trình chỉnh sửa trong trình duyệt");
    browserPanel.alignChildren = "fill";
    var current = browserPanel.add("button", undefined, "Mở tài liệu hiện tại trong Lilyzono");
    var all = browserPanel.add("button", undefined, "Mở các tài liệu đang mở trong Lilyzono");
    var edit = browserPanel.add("button", undefined, "Chỉnh lớp tài liệu hiện tại trong Lilyzono");
    var receive = browserPanel.add("button", undefined, "Nhận kết quả từ Lilyzono");
    var load = browserPanel.add("button", undefined, "Mở PSD đã dàn chữ…");
    var merge = browserPanel.add("button", undefined, "Thêm lớp PSD vào tài liệu hiện tại…");
    dialog.add("button", undefined, "Đóng", {name: "cancel"});
    current.onClick = function () { dialog.close(2); };
    all.onClick = function () { dialog.close(3); };
    load.onClick = function () { dialog.close(4); };
    merge.onClick = function () { dialog.close(5); };
    edit.onClick = function () { dialog.close(6); };
    receive.onClick = function () { dialog.close(7); };
    var action = dialog.show();
    if (action === 7) {
        receiveOutput();
        return;
    }
    if (action === 4 || action === 5) {
        var file = File.openDialog("Mở PSD Lilyzono", "Photoshop:*.psd");
        if (!file) return;
        if (action === 4) app.open(file);
        else if (!app.documents.length) alert("Mở ảnh đích trong Photoshop trước.");
        else mergeOutput(file, app.activeDocument);
        return;
    }
    var nativeMode = "";
    if (action === 8) nativeMode = "cleanup";
    if (action === 9 || action === 10) nativeMode = "typeset";
    var chooseFonts = action === 10;
    if (!nativeMode && action !== 2 && action !== 3 && action !== 6) return;
    if (!bridge.exists) { alert("Giải nén trọn gói để có lilyzono-web.exe và thư mục docs cạnh script."); return; }
    if (!app.documents.length) { alert("Mở ảnh trong Photoshop trước."); return; }
    var allDocuments = action === 3 || Boolean(nativeMode && batch.value);
    if (allDocuments && app.documents.length > 50) { alert("Mỗi lượt tối đa 50 trang."); return; }
    if (nativeMode === "typeset" && !scriptFile) { alert("Tải bản dịch trước khi dàn chữ."); return; }

    function write(target, text, encoding) {
        target.encoding = encoding;
        if (!target.open("w")) throw Error("Không lưu được " + target.name);
        try { target.write(text); } finally { target.close(); }
    }

    function jsonString(value) {
        return '"' + value.replace(/[\x00-\x1f\x22\x5c]/g, function (character) {
            return "\\u" + ("0000" + character.charCodeAt(0).toString(16)).slice(-4);
        }) + '"';
    }
    function vbsString(value) {
        return '"' + value.replace(/"/g, '""') + '"';
    }
    function arg(value) {
        return '"' + value + '"';
    }
    function mergeOutput(file, target, nativeMode) {
        app.activeDocument = target;
        var targetId = documentId(target);
        var history = target.activeHistoryState;
        var beforeCount = app.documents.length;
        var source = app.open(file);
        var closeSource = app.documents.length > beforeCount;
        try {
            if (!closeSource && documentId(source) === targetId) throw Error("Chọn PSD khác với tài liệu đích.");
            if (source.width.as("px") !== target.width.as("px") || source.height.as("px") !== target.height.as("px")) {
                throw Error("PSD và ảnh đích cần cùng kích thước.");
            }
            var imported = [];
            for (var i = source.layers.length - 1; i >= 0; i--) {
                var layer = source.layers[i];
                if (layer.name === "Ảnh gốc") continue;
                if (layer.name === "Xóa chữ" || layer.name === "Thoại Lilyzono" || layer.name === "Nét vẽ") imported.push(layer);
            }
            if (!imported.length) throw Error("PSD chưa có lớp dàn chữ của Lilyzono.");
            var group;
            if (nativeMode) {
                app.activeDocument = target;
                try { group = target.layerSets.getByName("Lilyzono"); }
                catch (missing) { group = target.layerSets.add(); group.name = "Lilyzono"; }
                group.visible = true;
            }
            for (var j = 0; j < imported.length; j++) {
                app.activeDocument = source;
                var layerName = imported[j].name;
                var result = imported[j].duplicate(target, ElementPlacement.PLACEATBEGINNING);
                if (group) {
                    app.activeDocument = target;
                    var replaced = [];
                    for (var k = group.layers.length - 1; k >= 0; k--) {
                        if (group.layers[k].name === layerName) replaced.push(group.layers[k]);
                    }
                    if (group.layers.length) {
                        if (layerName === "Xóa chữ") {
                            result.move(group.layers[group.layers.length - 1], ElementPlacement.PLACEAFTER);
                        } else result.move(group.layers[0], ElementPlacement.PLACEBEFORE);
                    } else if (result.typename === "LayerSet") {
                        var anchor = group.artLayers.add();
                        result.move(anchor, ElementPlacement.PLACEBEFORE);
                        anchor.remove();
                    } else {
                        result.move(group, ElementPlacement.INSIDE);
                    }
                    for (var r = 0; r < replaced.length; r++) replaced[r].remove();
                }
            }
            return true;
        } catch (error) {
            app.activeDocument = target;
            if (target.activeHistoryState !== history) target.activeHistoryState = history;
            alert(error.message);
            return false;
        } finally {
            if (closeSource) source.close(SaveOptions.DONOTSAVECHANGES);
            app.activeDocument = target;
        }
    }

    function documentId(doc) {
        if (Number(doc.id) > 0) return Number(doc.id);
        try {
            var reference = new ActionReference();
            var key = stringIDToTypeID("documentID");
            reference.putProperty(charIDToTypeID("Prpr"), key);
            reference.putEnumerated(charIDToTypeID("Dcmn"), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
            return executeActionGet(reference).getInteger(key);
        } catch (error) { return 0; }
    }

    function stem(name) {
        return name.replace(/\.[^.]+$/, "");
    }

    function pendingOutputs(root) {
        var files = root.exists ? root.getFiles() : [];
        var results = [];
        for (var i = 0; i < files.length; i++) {
            var folder = files[i];
            if (!(folder instanceof Folder) || !/^[A-Za-z0-9]{24}$/.test(folder.name)) continue;
            var receipt = new File(folder.fsName + "/ready.txt");
            var psd = new File(folder.fsName + "/result.psd");
            receipt.encoding = "UTF-8";
            if (!psd.exists || !receipt.exists || !receipt.open("r")) continue;
            try {
                var lines = receipt.read().split(/\r?\n/);
                if ((lines[0] === "lettering" || lines[0] === "open") && /^\d+$/.test(lines[1]) && lines[2]) {
                    results.push({ file: psd, receipt: receipt, mode: lines[0],
                        id: Number(lines[1]), name: lines[2], time: receipt.modified });
                }
            } finally { receipt.close(); }
        }
        results.sort(function (a, b) { return b.time - a.time; });
        return results;
    }

    function findTarget(result) {
        if (!result.id || result.mode !== "lettering" || !app.documents.length) return null;
        var active = app.activeDocument;
        try {
            for (var i = 0; i < app.documents.length; i++) {
                var doc = app.documents[i];
                if (stem(doc.name) !== stem(result.name)) continue;
                app.activeDocument = doc;
                if (documentId(doc) === result.id) return doc;
            }
        } finally { app.activeDocument = active; }
        return null;
    }

    function openCopy(result) {
        var source = app.open(result.file);
        try { return source.duplicate(stem(result.name) + " · Lilyzono"); }
        finally { source.close(SaveOptions.DONOTSAVECHANGES); }
    }

    function receiveOutput() {
        var results = pendingOutputs(new Folder(Folder.temp.fsName + "/LilyzonoPhotoshopOutbox"));
        if (!results.length) { alert("Chưa có PSD từ Lilyzono. Bấm Gửi về Photoshop trong trình dàn chữ trước."); return; }
        var picker = new Window("dialog", "Nhận PSD từ Lilyzono");
        picker.alignChildren = "fill";
        var labels = [];
        for (var i = 0; i < results.length; i++) labels.push(results[i].name + " · " + results[i].time.toLocaleString());
        var selected = picker.add("dropdownlist", undefined, labels);
        selected.selection = 0;
        var add = picker.add("button", undefined, "Thêm lớp vào tài liệu gốc");
        var open = picker.add("button", undefined, "Mở bản sao PSD");
        picker.add("button", undefined, "Đóng", { name: "cancel" });
        function updateTarget() { add.enabled = Boolean(findTarget(results[selected.selection.index])); }
        selected.onChange = updateTarget;
        updateTarget();
        add.onClick = function () { picker.close(2); };
        open.onClick = function () { picker.close(3); };
        var choice = picker.show();
        if (choice !== 2 && choice !== 3) return;
        var result = results[selected.selection.index];
        try {
            if (choice === 2) {
                var target = findTarget(result);
                if (!target) throw Error("Tài liệu gốc đã đóng. Bạn có thể mở bản sao PSD.");
                if (!mergeOutput(result.file, target)) return;
            } else app.activeDocument = openCopy(result);
            if (result.receipt.remove() && result.file.remove()) result.file.parent.remove();
        } catch (error) { alert(error.message); }
    }

    function read(path) {
        var file = new File(path);
        file.encoding = "UTF-8";
        if (!file.exists || !file.open("r")) return "";
        try { return file.read(); } finally { file.close(); }
    }

    function encodeChoices(choices) {
        function section(choices) {
            var items = [];
            for (var key in choices) {
                if (!choices.hasOwnProperty(key)) continue;
                var font = choices[key];
                var item = "null";
                if (font) item = '{"name":' + jsonString(font.name) +
                    ',"postscript":' + jsonString(font.postscript) + ',"style":' + jsonString(font.style || "") +
                    ',"italic":' + Boolean(font.italic) + '}';
                items.push(jsonString(key) + ":" + item);
            }
            return "{" + items.join(",") + "}";
        }
        return '{"frames":' + section(choices.frames) + ',"kinds":' + section(choices.kinds) + '}';
    }

    function finishNative(temp, documents, nativeMode, chooseFonts, initialPage) {
        var progress = new Window("palette", productName);
        var label = progress.add("statictext", undefined, "Đang mở bộ xử lý…", { truncate: "end" });
        label.characters = 68;
        var cancel = progress.add("button", undefined, "Hủy");
        var cancelled = false;
        cancel.onClick = function () { cancelled = true; };
        progress.onClose = function () { cancelled = true; return true; };
        progress.show();
        var session;
        var started = new Date().getTime();
        var deadline = started + documents.length * 480000 + 60000;
        var message;
        var pickedFonts = false;
        try {
            while (new Date().getTime() < deadline) {
                if (cancelled) {
                    write(new File(temp.fsName + "/cancel.txt"), "cancel", "UTF-8");
                    return;
                }
                if (!session) {
                    var failure = read(temp.fsName + "/failure.txt");
                    if (failure) throw Error(failure);
                    var ticket = read(temp.fsName + "/ticket.txt");
                    if (/^[a-zA-Z0-9]{24}$/.test(ticket)) {
                        session = Folder.temp.fsName + "/LilyzonoPhotoshopSessions/" + ticket;
                    } else if (new Date().getTime() - started > 30000) {
                        throw Error("Không khởi động được cầu nối lilyzono-web.exe. Hãy giải nén đủ tệp và thử lại.");
                    }
                }
                if (session) {
                    var done = read(session + "/done.txt");
                    if (done) {
                        message = done.replace(/^[^\n]*\n/, "");
                        if (done.indexOf("done\n") !== 0) throw Error(message);
                        break;
                    }
                    if (chooseFonts && !pickedFonts) {
                        var scan = read(session + "/font-scan.tsv");
                        if (scan) {
                            progress.hide();
                            var openedAt = new Date().getTime();
                            try {
                                var pickerPath = new File(folder.fsName + "/font-picker.jsxinc");
                                if (!pickerPath.exists) throw Error("Thiếu menu chọn font. Hãy giải nén lại gói Lilyzono.");
                                var pick = $.evalFile(pickerPath);
                                var choices = pick(scan, session, initialPage);
                                if (!choices) {
                                    write(new File(temp.fsName + "/cancel.txt"), "cancel", "UTF-8");
                                    return;
                                }
                                var choiceFile = new File(session + "/font-pick.pending");
                                write(choiceFile, encodeChoices(choices), "UTF-8");
                                if (!choiceFile.rename("font-pick.json")) throw Error("Không lưu được lựa chọn font.");
                                pickedFonts = true;
                            } catch (error) {
                                write(new File(temp.fsName + "/cancel.txt"), "cancel", "UTF-8");
                                throw error;
                            }
                            deadline += new Date().getTime() - openedAt;
                            progress.show();
                        }
                    }
                    var status = read(session + "/progress.txt");
                    if (status) label.text = status.replace(/^progress\n/, "");
                }
                progress.update();
                $.sleep(250);
            }
        } finally { progress.close(); }
        if (!message) {
            write(new File(temp.fsName + "/cancel.txt"), "cancel", "UTF-8");
            throw Error("Quá thời gian xử lý. Thử lại từng trang.");
        }
        var failed = 0;
        var applyText;
        if (nativeMode === "typeset") {
            var script = new File(folder.fsName + "/native-typeset.jsxinc");
            if (!script.exists) throw Error("Thiếu bộ đặt chữ Photoshop. Hãy giải nén lại gói Lilyzono.");
            applyText = $.evalFile(script);
        }
        var firstError = "";
        for (var i = 0; i < documents.length; i++) {
            if (applyText) {
                var plan = read(session + "/" + i + ".typeset.tsv");
                if (!plan) continue;
                try { applyText(plan, documents[i]); }
                catch (error) { failed++; if (!firstError) firstError = error.message; }
                continue;
            }
            var psd = new File(session + "/" + i + ".psd");
            if (!psd.exists) continue;
            if (!mergeOutput(psd, documents[i], nativeMode)) failed++;
        }
        new File(temp.fsName + "/ticket.txt").remove();
        temp.remove();
        alert(failed ? message + " Không thêm được lớp cho " + failed + " trang. " + firstError : message);
    }

    var temp = new Folder(Folder.temp.fsName + "/LilyzonoAdobe-" + new Date().getTime() + "-" + Math.floor(Math.random() * 100000));
    if (!temp.create()) { alert("Không tạo được thư mục tạm."); return; }

    var active = app.activeDocument;
    var oldDialogs = app.displayDialogs;
    var docs = [];
    var names = [];
    var documentIds = [];
    var initialPage = 0;
    var editLayers = action === 6;
    var extension = editLayers ? ".psd" : ".png";
    var input = nativeMode ? new Folder(temp.fsName + "/input") : temp;
    try {
        if (nativeMode && !input.create()) throw Error("Không tạo được thư mục ảnh.");
        app.displayDialogs = DialogModes.NO;
        if (!allDocuments) docs.push(active);
        else for (var i = 0; i < app.documents.length; i++) docs.push(app.documents[i]);
        for (var index = 0; index < docs.length; index++) {
            var doc = docs[index];
            if (doc === active) initialPage = index;
            app.activeDocument = doc;
            var copy = doc.duplicate();
            try {
                if (nativeMode) {
                    try { copy.layerSets.getByName("Lilyzono").visible = false; } catch (missing) {}
                }
                if (copy.mode !== DocumentMode.RGB) copy.changeMode(ChangeMode.RGB);
                if (copy.bitsPerChannel !== BitsPerChannelType.EIGHT) copy.bitsPerChannel = BitsPerChannelType.EIGHT;
                var options = editLayers ? new PhotoshopSaveOptions() : new PNGSaveOptions();
                if (editLayers) options.layers = true;
                copy.saveAs(new File(input.fsName + "/" + index + extension), options, true, Extension.LOWERCASE);
            } finally {
                copy.close(SaveOptions.DONOTSAVECHANGES);
            }
            var name = stem(doc.name) + extension;
            names.push(jsonString(name));
            documentIds.push(documentId(doc));
        }
        var settings = "";
        if (nativeMode) {
            if (nativeMode === "typeset" && !scriptFile.copy(new File(input.fsName + "/translation.bin"))) {
                throw Error("Không đọc được bản dịch đã chọn.");
            }
            settings = ',"action":' + jsonString(nativeMode) +
                ',"language":' + jsonString(language.selection.index ? "vi" : "en") +
                ',"readingOrder":' + jsonString(order.selection.index ? "ltr" : "rtl");
            if (nativeMode === "typeset") settings += ',"translation":' + jsonString(scriptFile.displayName || scriptFile.name);
            if (chooseFonts) settings += ',"chooseFonts":true';
        }
        write(new File(input.fsName + "/request.json"), '{"pages":[' + names.join(",") + '],"layers":' + editLayers +
            ',"documents":[' + documentIds.join(",") + ']' + settings + '}', "UTF-8");
        var launcher = new File(temp.fsName + "/launch.vbs");
        write(launcher, [
            'Set shell = CreateObject("WScript.Shell")',
            'Set fs = CreateObject("Scripting.FileSystemObject")',
            'fs.DeleteFile WScript.ScriptFullName',
            'On Error Resume Next',
            'shell.Run ' + vbsString(arg(bridge.fsName) + ' photoshop ' + arg(temp.fsName) +
              (nativeMode ? ' --inside-photoshop' : '')) + ', 0, False',
            'If Err.Number <> 0 Then MsgBox "Không khởi chạy được lilyzono-web.exe."'
        ].join("\r\n"), "UTF-16");
        if (!launcher.execute()) throw Error("Không mở được Lilyzono.");
        if (nativeMode) finishNative(temp, docs, nativeMode, chooseFonts, initialPage);
    } catch (error) {
        alert(error.message);
    } finally {
        app.displayDialogs = oldDialogs;
        app.activeDocument = active;
    }
}());
