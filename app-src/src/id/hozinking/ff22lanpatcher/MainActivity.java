package id.hozinking.ff22lanpatcher;

import android.app.Activity;
import android.content.Intent;
import android.content.res.AssetManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import id.hozinking.ff22lanpatcher.core.AtomicOutputCommitter;
import id.hozinking.ff22lanpatcher.core.PatcherCore;

/**
 * UI patcher FF22LAN: pilih APK sumber dan folder output lewat SAF
 * (Storage Access Framework), lalu patch + tanda tangani v2. Nama output
 * selalu tetap; hasil sebelumnya ditimpa lewat berkas sementara dan
 * cadangan sementara, bukan salinan bernomor.
 * Semua teks Bahasa Indonesia, dibangun programatik tanpa resource.
 */
public class MainActivity extends Activity {

    private static final int REQ_PICK_INPUT = 1;
    private static final int REQ_PICK_OUTPUT = 2;
    private static final String OUTPUT_NAME = "ff22lan-patched.apk";
    private static final String TEMP_NAME = ".ff22lan-patched.apk.tmp";
    private static final String BACKUP_NAME = ".ff22lan-patched.apk.bak";

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    private Uri inputUri;
    private Uri outputTreeUri;
    private boolean busy;

    private TextView inputLabel;
    private TextView outputLabel;
    private TextView statusLabel;
    private TextView logView;
    private ScrollView logScroll;
    private ProgressBar progressBar;
    private Button pickInputButton;
    private Button pickOutputButton;
    private Button startButton;
    private RadioGroup difficultyGroup;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        int pad = dp(16);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText("Universal Patcher");
        title.setTextSize(22);
        root.addView(title);

        TextView subtitle = new TextView(this);
        subtitle.setText("Patcher modular: APK dikenali dari package, versi, hash, dan struktur; "
                + "modul yang tidak cocok ditolak tanpa mengubah APK. Modul pertama "
                + "FF22LAN 1.70.0. Fitur hasil patch: auto-login offline, guild + 20 player dummy aktif, "
                + "V-Badge/Unlock-All otomatis, bot training/CS/ranked. "
                + "Catatan jujur: login dan server lokal/LAN, tetapi SDK lama "
                + "(Firebase/Facebook/AppsFlyer) di dex asli masih bisa mencoba "
                + "jaringan; sebagian menu server lama juga masih stub kosong.\n"
                + "Patcher mengganti classes3.dex, menambah overlay server "
                + "assets/ff22patch/, menerapkan patch byte libmatchserver.so, "
                + "membuang tanda tangan lama, menyelaraskan berkas .so, lalu "
                + "menandatangani ulang (APK Signature Scheme v2). "
                + "Hasil selalu bernama " + OUTPUT_NAME + "; bila hasil sebelumnya "
                + "ada di folder yang sama, hasil itu ditimpa dan tidak dibuat "
                + "salinan bernomor. Karena kunci tanda tangan berubah, APK lama "
                + "harus di-uninstall sebelum memasang hasil patch.");
        subtitle.setPadding(0, dp(4), 0, dp(12));
        root.addView(subtitle);

        pickInputButton = new Button(this);
        pickInputButton.setText("1. Pilih APK");
        pickInputButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                        "application/vnd.android.package-archive",
                        "application/octet-stream",
                        "application/zip"});
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                        | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                startActivityForResult(intent, REQ_PICK_INPUT);
            }
        });
        root.addView(pickInputButton);

        inputLabel = new TextView(this);
        inputLabel.setText("APK sumber: belum dipilih");
        inputLabel.setPadding(0, dp(4), 0, dp(10));
        root.addView(inputLabel);

        pickOutputButton = new Button(this);
        pickOutputButton.setText("2. Pilih folder APK hasil");
        pickOutputButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                        | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                        | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                        | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
                startActivityForResult(intent, REQ_PICK_OUTPUT);
            }
        });
        root.addView(pickOutputButton);

        outputLabel = new TextView(this);
        outputLabel.setText("APK hasil: " + OUTPUT_NAME + " (folder belum dipilih)");
        outputLabel.setPadding(0, dp(4), 0, dp(10));
        root.addView(outputLabel);

        TextView difficultyLabel = new TextView(this);
        difficultyLabel.setText("Kesulitan bot training:");
        difficultyLabel.setPadding(0, dp(2), 0, dp(2));
        root.addView(difficultyLabel);

        difficultyGroup = new RadioGroup(this);
        difficultyGroup.setOrientation(RadioGroup.HORIZONTAL);
        String[] difficultyNames = new String[]{"Diam", "Santai", "Normal", "Brutal"};
        for (int i = 0; i < difficultyNames.length; i++) {
            RadioButton option = new RadioButton(this);
            option.setId(100 + i);
            option.setText(difficultyNames[i]);
            difficultyGroup.addView(option);
        }
        difficultyGroup.check(102); // Normal
        root.addView(difficultyGroup);

        TextView difficultyNote = new TextView(this);
        difficultyNote.setText("Pilihan disimpan di APK hasil sebagai "
                + "assets/ff22patch/training-difficulty.txt dan dibaca saat game "
                + "menyalakan match server (env MATCH_CS_BOT=1 + "
                + "MATCH_CS_BOT_DIFFICULTY).");
        difficultyNote.setTextSize(12);
        difficultyNote.setPadding(0, dp(2), 0, dp(10));
        root.addView(difficultyNote);

        startButton = new Button(this);
        startButton.setText("3. Mulai patch");
        startButton.setEnabled(false);
        startButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startPatch();
            }
        });
        root.addView(startButton);

        progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setMax(100);
        progressBar.setProgress(0);
        LinearLayout.LayoutParams progressParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        progressParams.topMargin = dp(12);
        root.addView(progressBar, progressParams);

        statusLabel = new TextView(this);
        statusLabel.setText("Siap.");
        statusLabel.setPadding(0, dp(4), 0, dp(8));
        root.addView(statusLabel);

        logView = new TextView(this);
        logView.setTextSize(12);
        logView.setTextIsSelectable(true);
        logScroll = new ScrollView(this);
        logScroll.addView(logView);
        root.addView(logScroll, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        setContentView(root);
        appendLog("Patcher universal siap. Modul terdaftar: ff22lan-1.70.0-arm64.");
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (resultCode != RESULT_OK || data == null || data.getData() == null) {
            return;
        }
        Uri uri = data.getData();
        int flags = data.getFlags()
                & (Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        try {
            getContentResolver().takePersistableUriPermission(uri, flags);
        } catch (SecurityException ignored) {
            // Sebagian penyedia berkas tidak mendukung izin persisten; izin
            // sesi ini tetap cukup untuk patch sekarang.
        }
        if (requestCode == REQ_PICK_INPUT) {
            inputUri = uri;
            inputLabel.setText("APK sumber: " + displayName(uri));
            appendLog("APK sumber dipilih: " + displayName(uri));
            validatePickedInput();
        } else if (requestCode == REQ_PICK_OUTPUT) {
            outputTreeUri = uri;
            outputLabel.setText("APK hasil: " + displayName(uri) + "/" + OUTPUT_NAME
                    + " (menimpa hasil sebelumnya)");
            appendLog("Folder hasil dipilih: " + displayName(uri)
                    + "; nama tetap " + OUTPUT_NAME + ".");
        }
        updateButtons();
    }

    private void validatePickedInput() {
        final Uri uri = inputUri;
        setBusy(true, "Memvalidasi APK sumber…");
        executor.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    PatcherCore.Validation v = PatcherCore.validate(
                            new PatcherCore.InputSupplier() {
                                @Override
                                public InputStream open() throws IOException {
                                    InputStream in = getContentResolver().openInputStream(uri);
                                    if (in == null) {
                                        throw new IOException("Tidak bisa membuka APK sumber.");
                                    }
                                    return in;
                                }
                            }, listener());
                    appendLogUi("Validasi lolos: " + v.identity.summary()
                            + ", modul " + v.moduleMatch.module.id()
                            + ", " + v.entryCount + " entri, "
                            + (v.totalUncompressed / (1024 * 1024)) + " MiB.");
                    for (String warning : v.warnings) {
                        appendLogUi("Peringatan: " + warning);
                    }
                    setBusyUi(false, "APK sumber valid. Pilih folder hasil, lalu mulai patch.");
                } catch (final Exception e) {
                    appendLogUi("Validasi gagal: " + messageOf(e));
                    setBusyUi(false, "APK sumber tidak valid — lihat log.");
                    toastUi("APK sumber tidak valid");
                }
            }
        });
    }

    private void startPatch() {
        if (inputUri == null || outputTreeUri == null || busy) {
            return;
        }
        final Uri in = inputUri;
        final Uri outTree = outputTreeUri;
        final String difficulty = selectedDifficulty();
        setBusy(true, "Mem-patch… jangan tutup aplikasi.");
        progressBar.setProgress(0);
        executor.execute(new Runnable() {
            @Override
            public void run() {
                Uri temporary = null;
                try {
                    recoverOutputState(outTree);
                    temporary = createFixedChild(outTree, TEMP_NAME);
                    final Uri temporaryOutput = temporary;
                    PatcherCore.Result result = PatcherCore.patch(
                            new PatcherCore.InputSupplier() {
                                @Override
                                public InputStream open() throws IOException {
                                    InputStream stream =
                                            getContentResolver().openInputStream(in);
                                    if (stream == null) {
                                        throw new IOException("Tidak bisa membuka APK sumber.");
                                    }
                                    return stream;
                                }
                            },
                            new PatcherCore.OutputSupplier() {
                                @Override
                                public OutputStream open() throws IOException {
                                    OutputStream stream = getContentResolver()
                                            .openOutputStream(temporaryOutput, "wt");
                                    if (stream == null) {
                                        throw new IOException(
                                                "Tidak bisa membuka berkas hasil sementara.");
                                    }
                                    return stream;
                                }
                            },
                            new AndroidPatchAssets(),
                            getCacheDir(),
                            listener(),
                            optionsWithDifficulty(difficulty));
                    Map<String, Uri> children = listTreeChildren(outTree);
                    AtomicOutputCommitter.CommitResult<Uri> committed =
                            AtomicOutputCommitter.commit(
                                    new SafOutputStore(),
                                    temporaryOutput,
                                    children.get(OUTPUT_NAME),
                                    children.get(BACKUP_NAME),
                                    OUTPUT_NAME,
                                    BACKUP_NAME);
                    temporary = null;
                    appendLogUi(committed.replacedPrevious
                            ? "Hasil sebelumnya ditimpa: " + OUTPUT_NAME + "."
                            : "Hasil dibuat: " + OUTPUT_NAME + ".");
                    if (!committed.backupDeleted) {
                        appendLogUi("Peringatan: cadangan sementara " + BACKUP_NAME
                                + " belum terhapus; hapus manual bila masih ada.");
                    }
                    setBusyUi(false, "Selesai. " + OUTPUT_NAME + " (" + result.outputBytes
                            + " byte) siap dipasang (uninstall APK lama dulu).");
                    toastUi("Patch selesai");
                } catch (final Exception e) {
                    if (temporary != null) {
                        try {
                            deleteDocumentQuietly(temporary);
                        } catch (Exception ignored) {
                            // Kegagalan membersihkan berkas sementara tidak
                            // boleh menutupi penyebab patch gagal.
                        }
                    }
                    appendLogUi("Patch gagal: " + messageOf(e));
                    appendLogUi("Hasil sebelumnya tidak ditimpa bila patch belum selesai; "
                            + "berkas sementara dibersihkan.");
                    setBusyUi(false, "Patch gagal — lihat log.");
                    toastUi("Patch gagal");
                }
            }
        });
    }

    /**
     * Pulihkan keadaan sisa proses yang terputus sebelum patch baru dimulai:
     * cadangan tanpa output tetap adalah hasil lama yang harus dikembalikan;
     * cadangan bersama output tetap dan berkas sementara adalah sisa yang
     * aman dihapus. Dengan begitu nama tetap tidak pernah digandakan.
     */
    private void recoverOutputState(Uri treeUri) throws Exception {
        Map<String, Uri> children = listTreeChildren(treeUri);
        Uri output = children.get(OUTPUT_NAME);
        Uri backup = children.get(BACKUP_NAME);
        Uri temporary = children.get(TEMP_NAME);
        if (temporary != null) {
            deleteDocumentQuietly(temporary);
            appendLogUi("Berkas sementara sisa dibersihkan.");
        }
        if (backup != null && output == null) {
            Uri restored = renameDocumentChecked(backup, OUTPUT_NAME);
            if (restored == null) {
                throw new IOException("Gagal memulihkan hasil lama dari cadangan.");
            }
            appendLogUi("Hasil lama dipulihkan dari cadangan sementara.");
        } else if (backup != null) {
            deleteDocumentQuietly(backup);
            appendLogUi("Cadangan sementara sisa dibersihkan.");
        }
    }

    private Uri createFixedChild(Uri treeUri, String name) throws Exception {
        Map<String, Uri> children = listTreeChildren(treeUri);
        Uri stale = children.get(name);
        if (stale != null) {
            deleteDocumentQuietly(stale);
        }
        Uri parent = DocumentsContract.buildDocumentUriUsingTree(treeUri,
                DocumentsContract.getTreeDocumentId(treeUri));
        Uri created = DocumentsContract.createDocument(getContentResolver(), parent,
                "application/vnd.android.package-archive", name);
        if (created == null) {
            throw new IOException("Tidak bisa membuat berkas sementara " + name + ".");
        }
        String actualName = displayName(created);
        if (!name.equals(actualName)) {
            deleteDocumentQuietly(created);
            throw new IOException("Penyedia berkas mengubah nama menjadi " + actualName
                    + "; patch dibatalkan agar tidak ada salinan bernomor.");
        }
        return created;
    }

    private Map<String, Uri> listTreeChildren(Uri treeUri) throws IOException {
        String treeDocumentId = DocumentsContract.getTreeDocumentId(treeUri);
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(
                treeUri, treeDocumentId);
        Map<String, Uri> children = new HashMap<String, Uri>();
        Cursor cursor = null;
        try {
            cursor = getContentResolver().query(childrenUri,
                    new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                            DocumentsContract.Document.COLUMN_DISPLAY_NAME},
                    null, null, null);
            if (cursor == null) {
                throw new IOException("Tidak bisa membaca folder hasil.");
            }
            while (cursor.moveToNext()) {
                String documentId = cursor.getString(0);
                String name = cursor.getString(1);
                if (documentId != null && name != null) {
                    children.put(name, DocumentsContract.buildDocumentUriUsingTree(
                            treeUri, documentId));
                }
            }
        } finally {
            if (cursor != null) {
                cursor.close();
            }
        }
        return children;
    }

    private Uri renameDocumentChecked(Uri document, String newName) throws IOException {
        Uri renamed = DocumentsContract.renameDocument(
                getContentResolver(), document, newName);
        if (renamed == null) {
            throw new IOException("Penyedia berkas menolak mengganti nama ke " + newName + ".");
        }
        String actualName = displayName(renamed);
        if (!newName.equals(actualName)) {
            throw new IOException("Penyedia berkas mengubah nama menjadi " + actualName
                    + "; dibatalkan agar tidak ada salinan bernomor.");
        }
        return renamed;
    }

    private void deleteDocumentQuietly(Uri document) throws IOException {
        if (document != null && !DocumentsContract.deleteDocument(
                getContentResolver(), document)) {
            throw new IOException("Tidak bisa menghapus " + displayName(document) + ".");
        }
    }

    /** Adapter SAF untuk penukaran atomik output tetap. */
    private final class SafOutputStore implements AtomicOutputCommitter.Store<Uri> {
        @Override
        public boolean exists(Uri item) {
            Cursor cursor = null;
            try {
                cursor = getContentResolver().query(item,
                        new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID},
                        null, null, null);
                return cursor != null && cursor.moveToFirst();
            } catch (Exception ignored) {
                return false;
            } finally {
                if (cursor != null) {
                    cursor.close();
                }
            }
        }

        @Override
        public void delete(Uri item) throws Exception {
            deleteDocumentQuietly(item);
        }

        @Override
        public Uri rename(Uri item, String newName) throws Exception {
            return renameDocumentChecked(item, newName);
        }
    }

    private String selectedDifficulty() {
        int checked = difficultyGroup.getCheckedRadioButtonId();
        int index = checked - 100;
        if (index < 0 || index >= PatcherCore.TRAINING_DIFFICULTIES.length) {
            return PatcherCore.DEFAULT_TRAINING_DIFFICULTY;
        }
        return PatcherCore.TRAINING_DIFFICULTIES[index];
    }

    private static PatcherCore.PatchOptions optionsWithDifficulty(String difficulty) {
        PatcherCore.PatchOptions options = new PatcherCore.PatchOptions();
        options.trainingDifficulty = difficulty;
        return options;
    }

    private PatcherCore.Listener listener() {
        return new PatcherCore.Listener() {
            @Override
            public void onProgress(final int percent, final String message) {
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        if (percent >= 0) {
                            progressBar.setProgress(percent);
                        }
                        if (message != null) {
                            statusLabel.setText(message);
                        }
                    }
                });
            }

            @Override
            public void onLog(String message) {
                appendLogUi(message);
            }
        };
    }

    /** Aset patch dari assets/patch/ di dalam APK patcher ini. */
    private final class AndroidPatchAssets implements PatcherCore.PatchAssets {
        private final AssetManager assets = getAssets();

        @Override
        public InputStream openClasses3Dex() throws IOException {
            return assets.open("patch/classes3.dex");
        }

        @Override
        public List<String> listOverlay() throws IOException {
            List<String> out = new ArrayList<String>();
            collect("patch/ff22patch", "", out);
            Collections.sort(out);
            return out;
        }

        private void collect(String assetDir, String relative, List<String> out)
                throws IOException {
            String[] children = assets.list(assetDir);
            if (children == null) {
                return;
            }
            for (String child : children) {
                String childAsset = assetDir + "/" + child;
                String childRel = relative.length() == 0 ? child : relative + "/" + child;
                String[] grandChildren = assets.list(childAsset);
                if (grandChildren != null && grandChildren.length > 0) {
                    collect(childAsset, childRel, out);
                } else {
                    out.add(childRel);
                }
            }
        }

        @Override
        public InputStream openOverlay(String relativeName) throws IOException {
            return assets.open("patch/ff22patch/" + relativeName);
        }

        @Override
        public InputStream openKeystore() throws IOException {
            return assets.open("patch/keystore.p12");
        }
    }

    // ------------------------------------------------------------------
    // Utilitas UI
    // ------------------------------------------------------------------

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private String displayName(Uri uri) {
        Cursor cursor = null;
        try {
            cursor = getContentResolver().query(uri,
                    new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
            if (cursor != null && cursor.moveToFirst()) {
                String name = cursor.getString(0);
                if (name != null && name.length() > 0) {
                    return name;
                }
            }
        } catch (Exception ignored) {
            // Jatuh ke URI mentah di bawah.
        } finally {
            if (cursor != null) {
                cursor.close();
            }
        }
        return String.valueOf(uri);
    }

    private void updateButtons() {
        difficultyGroup.setEnabled(!busy);
        for (int i = 0; i < difficultyGroup.getChildCount(); i++) {
            difficultyGroup.getChildAt(i).setEnabled(!busy);
        }
        pickInputButton.setEnabled(!busy);
        pickOutputButton.setEnabled(!busy);
        startButton.setEnabled(!busy && inputUri != null && outputTreeUri != null);
    }

    private void setBusy(boolean value, String status) {
        busy = value;
        statusLabel.setText(status);
        updateButtons();
    }

    private void setBusyUi(final boolean value, final String status) {
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                setBusy(value, status);
            }
        });
    }

    private void appendLog(String message) {
        logView.append(message + "\n");
        logScroll.post(new Runnable() {
            @Override
            public void run() {
                logScroll.fullScroll(View.FOCUS_DOWN);
            }
        });
    }

    private void appendLogUi(final String message) {
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                appendLog(message);
            }
        });
    }

    private void toastUi(final String message) {
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(MainActivity.this, message, Toast.LENGTH_LONG).show();
            }
        });
    }

    private static String messageOf(Exception e) {
        String msg = e.getMessage();
        return (msg == null || msg.length() == 0) ? e.toString() : msg;
    }

    @Override
    protected void onDestroy() {
        executor.shutdownNow();
        super.onDestroy();
    }
}
