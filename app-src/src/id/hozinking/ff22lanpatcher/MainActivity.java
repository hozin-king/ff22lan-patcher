package id.hozinking.ff22lanpatcher;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.content.res.AssetManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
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

import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import id.hozinking.ff22lanpatcher.core.AtomicOutputCommitter;
import id.hozinking.ff22lanpatcher.core.PatcherCore;
import id.hozinking.ff22lanpatcher.core.ServerPackage;

/**
 * UI Universal Patcher yang sederhana: pilih APK, tekan Patch. Sesudah
 * APK valid, Patch langsung aktif tanpa memilih folder: hasil otomatis
 * ditulis ke Download/UniversalPatcher/ff22lan-patched.apk lewat
 * MediaStore Downloads, menimpa hasil lama secara atomik lewat berkas
 * sementara + cadangan. Bila MediaStore tidak tersedia/ditolak sebelum
 * patch mulai, otomatis jatuh ke folder aplikasi di
 * Android/data/.../files/Download/UniversalPatcher.
 *
 * Opsi sekunder "Folder lain (opsional)" memakai SAF OpenDocumentTree
 * bila pengguna ingin hasil di folder pilihannya sendiri (tetap
 * ff22lan-patched.apk, tetap menimpa secara atomik); root Download
 * tidak pernah dipaksakan karena Android 11+ memblokir pemilihannya.
 * Pilihan folder diingat (izin persistable) dan bisa dikembalikan ke
 * Download otomatis. Folder pilihan yang tidak bisa dipakai tidak
 * diam-diam dialihkan ke Download — pengguna diberi tahu.
 *
 * Nama sementara/cadangan tanpa titik awal dan tanpa ekstensi ganda;
 * nama bernomor dari provider (MediaStore maupun SAF) diterima dan
 * dilacak lewat Uri-nya, hanya nama akhir yang wajib persis
 * ff22lan-patched.apk.
 */
public class MainActivity extends Activity {

    private static final int REQ_PICK_INPUT = 1;
    private static final int REQ_PICK_FOLDER = 2;
    private static final int REQ_PICK_LOG = 3;
    /** Log lengkap game hasil patch; ditulis game, bukan patcher ini. */
    private static final String LOG_NAME = "ff22-full.log";
    private static final String LOG_RELATIVE_PATH = "Download/FF22LAN";
    private static final String PREFS_NAME = "universal_patcher";
    private static final String PREF_OUTPUT_TREE_URI = "output_tree_uri";
    private static final String PREF_OUTPUT_TREE_LABEL = "output_tree_label";
    private static final String OUTPUT_NAME = AtomicOutputCommitter.OUTPUT_NAME;
    private static final String TEMP_NAME = AtomicOutputCommitter.TEMP_NAME;
    private static final String BACKUP_NAME = AtomicOutputCommitter.BACKUP_NAME;
    private static final String APK_MIME =
            "application/vnd.android.package-archive";

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    private Uri inputUri;
    private boolean inputValid;
    private boolean busy;
    /** Folder hasil pilihan pengguna (SAF); null = Download otomatis. */
    private Uri outputTreeUri;
    private String outputTreeLabel;

    private TextView inputLabel;
    private TextView destinationLabel;
    private TextView statusLabel;
    private TextView logView;
    private ScrollView logScroll;
    private ProgressBar progressBar;
    private Button pickInputButton;
    private Button pickFolderButton;
    private Button resetFolderButton;
    private Button startButton;
    private Button shareLogButton;
    private boolean logExportBusy;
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
        subtitle.setText("Pilih APK FF22LAN 1.70.0, lalu tekan Patch. "
                + "Server lengkap (15 MB) diunduh sekali dari GitHub lalu "
                + "disimpan; patch berikutnya tanpa unduh. "
                + "Uninstall APK lama sebelum memasang hasil patch.");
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
                        APK_MIME, "application/octet-stream", "application/zip"});
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                        | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                startActivityForResult(intent, REQ_PICK_INPUT);
            }
        });
        root.addView(pickInputButton);

        inputLabel = new TextView(this);
        inputLabel.setText("APK: belum dipilih");
        inputLabel.setPadding(0, dp(4), 0, dp(10));
        root.addView(inputLabel);

        // Opsi sekunder, bukan langkah wajib: Patch tetap aktif sesudah
        // APK dipilih walau folder ini tidak pernah disentuh.
        LinearLayout folderRow = new LinearLayout(this);
        folderRow.setOrientation(LinearLayout.HORIZONTAL);
        pickFolderButton = new Button(this);
        pickFolderButton.setText("Folder lain (opsional)");
        pickFolderButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                        | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                        | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                startActivityForResult(intent, REQ_PICK_FOLDER);
            }
        });
        folderRow.addView(pickFolderButton, new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        resetFolderButton = new Button(this);
        resetFolderButton.setText("Download otomatis");
        resetFolderButton.setVisibility(View.GONE);
        resetFolderButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                clearOutputFolder();
            }
        });
        folderRow.addView(resetFolderButton, new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        root.addView(folderRow);

        destinationLabel = new TextView(this);
        destinationLabel.setPadding(0, dp(4), 0, dp(10));
        root.addView(destinationLabel);
        updateDestinationLabel();

        TextView difficultyLabel = new TextView(this);
        difficultyLabel.setText("Kesulitan bot training:");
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
        difficultyGroup.setPadding(0, 0, 0, dp(10));
        root.addView(difficultyGroup);

        startButton = new Button(this);
        startButton.setText("2. Patch");
        startButton.setEnabled(false);
        startButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startPatch();
            }
        });
        root.addView(startButton);

        // Ekspor log berdiri sendiri: tidak menunggu APK dipilih/patch
        // selesai, jadi tetap aktif walau patch sedang berjalan.
        shareLogButton = new Button(this);
        shareLogButton.setText("Bagikan Log FF22LAN");
        LinearLayout.LayoutParams shareLogParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        shareLogParams.topMargin = dp(8);
        shareLogButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                exportLog();
            }
        });
        root.addView(shareLogButton, shareLogParams);

        TextView shareLogHint = new TextView(this);
        shareLogHint.setText("Log game di " + LOG_RELATIVE_PATH + "/" + LOG_NAME
                + " dibagikan untuk dikirim (mis. WhatsApp/Telegram). Bila "
                + "tidak terbaca otomatis, pilih berkasnya manual.");
        shareLogHint.setTextSize(12);
        shareLogHint.setPadding(0, dp(4), 0, 0);
        root.addView(shareLogHint);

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
        restoreOutputFolder();
        appendLog(outputTreeUri == null
                ? "Patcher siap. Hasil otomatis ke Download/UniversalPatcher/"
                        + OUTPUT_NAME + "; folder lain opsional."
                : "Patcher siap. Hasil ke folder pilihan \"" + outputTreeLabel
                        + "\"/" + OUTPUT_NAME + ".");
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_PICK_FOLDER) {
            onFolderPicked(resultCode, data);
            return;
        }
        if (requestCode == REQ_PICK_LOG) {
            onLogPicked(resultCode, data);
            return;
        }
        if (requestCode != REQ_PICK_INPUT) {
            return;
        }
        if (resultCode != RESULT_OK || data == null || data.getData() == null) {
            appendLog("Pemilihan APK dibatalkan.");
            return;
        }
        Uri uri = data.getData();
        int flags = data.getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION;
        try {
            getContentResolver().takePersistableUriPermission(uri, flags);
        } catch (SecurityException ignored) {
            // Izin sesi ini tetap cukup untuk patch sekarang.
        }
        inputUri = uri;
        inputValid = false;
        inputLabel.setText("APK: " + displayName(uri));
        appendLog("APK dipilih: " + displayName(uri));
        updateButtons();
        validatePickedInput();
    }

    /**
     * Folder pilihan hanya mengubah tujuan hasil; ia tidak pernah
     * menjadi syarat Patch. Batal/gagal memilih mempertahankan tujuan
     * sebelumnya (default Download otomatis bila belum pernah memilih).
     */
    private void onFolderPicked(int resultCode, Intent data) {
        if (resultCode != RESULT_OK || data == null || data.getData() == null) {
            appendLog("Pemilihan folder dibatalkan; hasil tetap ke "
                    + destinationDescribe() + ".");
            return;
        }
        Uri treeUri = data.getData();
        int writeFlag = data.getFlags() & Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
        if (!DocumentsContract.isTreeUri(treeUri) || writeFlag == 0) {
            appendLog("Folder itu tidak memberi izin tulis; hasil tetap ke "
                    + destinationDescribe() + ".");
            toastUi("Folder tidak bisa dipakai");
            return;
        }
        int flags = data.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        try {
            getContentResolver().takePersistableUriPermission(treeUri, flags);
        } catch (SecurityException ignored) {
            // Izin sesi ini tetap cukup untuk patch sekarang; pilihan
            // tidak akan dipulihkan sesudah aplikasi ditutup.
        }
        if (outputTreeUri != null && !outputTreeUri.equals(treeUri)) {
            try {
                getContentResolver().releasePersistableUriPermission(outputTreeUri,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION
                                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            } catch (SecurityException ignored) {
                // Folder lama izin sesi saja; abaikan.
            }
        }
        outputTreeUri = treeUri;
        outputTreeLabel = folderDisplayName(treeUri);
        SharedPreferences.Editor editor =
                getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit();
        editor.putString(PREF_OUTPUT_TREE_URI, treeUri.toString());
        editor.putString(PREF_OUTPUT_TREE_LABEL, outputTreeLabel);
        editor.apply();
        updateDestinationLabel();
        appendLog("Folder hasil dipilih: \"" + outputTreeLabel + "\". Hasil: "
                + outputTreeLabel + "/" + OUTPUT_NAME
                + " (menimpa hasil lama di folder itu).");
    }

    // ------------------------------------------------------------------
    // Ekspor/bagikan log game (Download/FF22LAN/ff22-full.log)
    // ------------------------------------------------------------------

    /**
     * Jalur termudah dulu: cari log lewat MediaStore (Downloads, lalu
     * Files) dan buktikan terbaca dengan membuka stream-nya. Log itu
     * milik aplikasi game, jadi pada Android 11+ scoped storage sering
     * menyembunyikannya dari patcher — bila query kosong/tidak terbaca,
     * jatuh ke SAF OpenDocument agar pengguna memilih ff22-full.log
     * sendiri (izin baca dari pemilih itu cukup untuk membagikannya).
     * Query berjalan di thread sendiri, bukan executor patch, supaya
     * tombol ini tetap jalan saat patch sedang berjalan.
     */
    private void exportLog() {
        if (logExportBusy) {
            return;
        }
        logExportBusy = true;
        updateButtons();
        appendLog("Mencari log " + LOG_RELATIVE_PATH + "/" + LOG_NAME + "…");
        new Thread(new Runnable() {
            @Override
            public void run() {
                final Uri found = findReadableLog();
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        logExportBusy = false;
                        updateButtons();
                        if (found != null) {
                            appendLog("Log ditemukan otomatis: "
                                    + LOG_RELATIVE_PATH + "/" + LOG_NAME + ".");
                            shareLog(found, LOG_NAME);
                        } else {
                            appendLog("Log tidak terbaca otomatis (wajar di "
                                    + "Android 11+: berkas aplikasi lain). "
                                    + "Pilih " + LOG_NAME + " di folder "
                                    + LOG_RELATIVE_PATH + " secara manual.");
                            pickLogViaSaf();
                        }
                    }
                });
            }
        }, "log-export").start();
    }

    /** @return Uri log yang terbukti bisa dibuka, atau null. */
    private Uri findReadableLog() {
        if (Build.VERSION.SDK_INT < 29) {
            return null; // Koleksi Downloads/RELATIVE_PATH mulai API 29.
        }
        Uri[] collections = new Uri[]{
                MediaStore.Downloads.getContentUri(
                        MediaStore.VOLUME_EXTERNAL_PRIMARY),
                MediaStore.Files.getContentUri(
                        MediaStore.VOLUME_EXTERNAL_PRIMARY)};
        for (Uri collection : collections) {
            Uri candidate = queryLogIn(collection);
            if (candidate != null && isReadable(candidate)) {
                return candidate;
            }
        }
        return null;
    }

    private Uri queryLogIn(Uri collection) {
        Cursor cursor = null;
        try {
            cursor = getContentResolver().query(collection,
                    new String[]{MediaStore.MediaColumns._ID,
                            MediaStore.MediaColumns.RELATIVE_PATH},
                    MediaStore.MediaColumns.DISPLAY_NAME + "=? AND "
                            + MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ?",
                    new String[]{LOG_NAME, LOG_RELATIVE_PATH + "%"},
                    MediaStore.MediaColumns.DATE_MODIFIED + " DESC");
            if (cursor == null) {
                return null;
            }
            while (cursor.moveToNext()) {
                String relative = cursor.getString(1);
                if (relative == null) {
                    continue;
                }
                String normalized = relative.endsWith("/")
                        ? relative.substring(0, relative.length() - 1)
                        : relative;
                if (LOG_RELATIVE_PATH.equals(normalized)) {
                    return ContentUris.withAppendedId(
                            collection, cursor.getLong(0));
                }
            }
        } catch (Exception ignored) {
            // Koleksi ditolak/kolom tidak ada: coba koleksi berikutnya,
            // akhirnya SAF. Bukan kegagalan yang perlu ditampilkan.
        } finally {
            if (cursor != null) {
                cursor.close();
            }
        }
        return null;
    }

    private boolean isReadable(Uri uri) {
        InputStream in = null;
        try {
            in = getContentResolver().openInputStream(uri);
            return in != null;
        } catch (Exception ignored) {
            return false;
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (IOException ignored) {
                    // Probe saja; abaikan.
                }
            }
        }
    }

    private void pickLogViaSaf() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                "text/plain", "application/octet-stream"});
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            // Petunjuk awal ke folder log; pemilih mengabaikannya bila
            // folder itu tidak ada/tidak bisa ditampilkan.
            intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI,
                    DocumentsContract.buildDocumentUri(
                            "com.android.externalstorage.documents",
                            "primary:" + LOG_RELATIVE_PATH));
        } catch (Exception ignored) {
            // Tanpa petunjuk pun pemilih tetap berfungsi.
        }
        try {
            startActivityForResult(intent, REQ_PICK_LOG);
        } catch (ActivityNotFoundException e) {
            appendLog("Tidak ada pemilih berkas di perangkat ini; kirim "
                    + LOG_RELATIVE_PATH + "/" + LOG_NAME
                    + " manual lewat pengelola berkas.");
            toastUi("Pemilih berkas tidak tersedia");
        }
    }

    private void onLogPicked(int resultCode, Intent data) {
        if (resultCode != RESULT_OK || data == null || data.getData() == null) {
            appendLog("Pemilihan log dibatalkan.");
            return;
        }
        Uri uri = data.getData();
        String name = displayName(uri);
        if (!LOG_NAME.equals(name)) {
            // Nama bernomor/salinan tetap dibagikan apa adanya; hanya
            // dicatat supaya tidak salah kirim berkas lain.
            appendLog("Berkas dipilih bernama \"" + name + "\", bukan "
                    + LOG_NAME + "; tetap dibagikan sesuai pilihan.");
        }
        shareLog(uri, name);
    }

    private void shareLog(Uri uri, String name) {
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType("text/plain");
        send.putExtra(Intent.EXTRA_STREAM, uri);
        send.putExtra(Intent.EXTRA_SUBJECT, "Log FF22LAN (" + name + ")");
        send.putExtra(Intent.EXTRA_TEXT,
                "Log FF22LAN: " + LOG_RELATIVE_PATH + "/" + name);
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        // ClipData membuat grant baca menempel ke Uri stream di semua
        // versi Android, termasuk Uri hasil SAF aplikasi lain.
        send.setClipData(ClipData.newUri(getContentResolver(), name, uri));
        try {
            startActivity(Intent.createChooser(send, "Bagikan Log FF22LAN"));
            appendLog("Membuka pilihan bagikan untuk " + name + ".");
        } catch (ActivityNotFoundException e) {
            appendLog("Tidak ada aplikasi penerima bagikan; salin/kirim "
                    + LOG_RELATIVE_PATH + "/" + LOG_NAME
                    + " manual lewat pengelola berkas.");
            toastUi("Tidak ada aplikasi penerima");
        }
    }

    /** Kembali ke tujuan default Download/UniversalPatcher otomatis. */
    private void clearOutputFolder() {
        if (outputTreeUri != null) {
            try {
                getContentResolver().releasePersistableUriPermission(outputTreeUri,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION
                                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            } catch (SecurityException ignored) {
                // Izin sesi saja; tidak ada yang perlu dilepas.
            }
        }
        outputTreeUri = null;
        outputTreeLabel = null;
        SharedPreferences.Editor editor =
                getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit();
        editor.remove(PREF_OUTPUT_TREE_URI);
        editor.remove(PREF_OUTPUT_TREE_LABEL);
        editor.apply();
        updateDestinationLabel();
        appendLog("Hasil kembali otomatis ke Download/UniversalPatcher/"
                + OUTPUT_NAME + ".");
    }

    /**
     * Pulihkan folder pilihan dari sesi sebelumnya hanya bila izin
     * tulis persistable-nya masih berlaku; bila sudah dicabut/folder
     * hilang, kembali ke Download otomatis dan beri tahu di log.
     */
    private void restoreOutputFolder() {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        String saved = prefs.getString(PREF_OUTPUT_TREE_URI, null);
        if (saved == null) {
            return;
        }
        Uri treeUri = Uri.parse(saved);
        boolean writeGranted = false;
        for (UriPermission permission
                : getContentResolver().getPersistedUriPermissions()) {
            if (permission.getUri().equals(treeUri)
                    && permission.isWritePermission()) {
                writeGranted = true;
                break;
            }
        }
        if (!writeGranted || !DocumentsContract.isTreeUri(treeUri)) {
            SharedPreferences.Editor editor = prefs.edit();
            editor.remove(PREF_OUTPUT_TREE_URI);
            editor.remove(PREF_OUTPUT_TREE_LABEL);
            editor.apply();
            outputTreeUri = null;
            outputTreeLabel = null;
            updateDestinationLabel();
            appendLog("Folder pilihan lama tidak bisa dipakai lagi; hasil "
                    + "kembali otomatis ke Download/UniversalPatcher/"
                    + OUTPUT_NAME + ".");
            return;
        }
        outputTreeUri = treeUri;
        outputTreeLabel = prefs.getString(PREF_OUTPUT_TREE_LABEL, null);
        if (outputTreeLabel == null || outputTreeLabel.length() == 0) {
            outputTreeLabel = folderDisplayName(treeUri);
        }
        updateDestinationLabel();
    }

    private String destinationDescribe() {
        return outputTreeUri == null
                ? AtomicOutputCommitter.DEFAULT_RELATIVE_PATH
                : outputTreeLabel;
    }

    private void updateDestinationLabel() {
        if (destinationLabel == null) {
            return;
        }
        destinationLabel.setText(outputTreeUri == null
                ? "Hasil: Download/UniversalPatcher/" + OUTPUT_NAME
                        + " (otomatis, menimpa hasil lama)"
                : "Hasil: " + outputTreeLabel + "/" + OUTPUT_NAME
                        + " (folder pilihan, menimpa hasil lama)");
        if (resetFolderButton != null) {
            resetFolderButton.setVisibility(
                    outputTreeUri == null ? View.GONE : View.VISIBLE);
        }
    }

    private String folderDisplayName(Uri treeUri) {
        try {
            Uri documentUri = DocumentsContract.buildDocumentUriUsingTree(
                    treeUri, DocumentsContract.getTreeDocumentId(treeUri));
            String name = displayName(documentUri);
            if (name != null && name.length() > 0
                    && !name.startsWith("content://")) {
                return name;
            }
        } catch (Exception ignored) {
            // Jatuh ke potongan Uri di bawah.
        }
        String segment = treeUri.getLastPathSegment();
        return (segment == null || segment.length() == 0)
                ? "folder pilihan" : segment;
    }

    private void validatePickedInput() {
        final Uri uri = inputUri;
        setBusy(true, "Memeriksa APK…");
        executor.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    PatcherCore.Validation v = PatcherCore.validate(
                            inputSupplier(uri), listener());
                    appendLogUi("APK valid: " + v.identity.summary()
                            + ", modul " + v.moduleMatch.module.id() + ".");
                    for (String warning : v.warnings) {
                        appendLogUi("Peringatan: " + warning);
                    }
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            if (uri.equals(inputUri)) {
                                inputValid = true;
                            }
                            setBusy(false, "APK valid. Tekan Patch.");
                        }
                    });
                } catch (final Exception e) {
                    appendLogUi("APK tidak valid: " + messageOf(e));
                    setBusyUi(false, "APK tidak valid — lihat log.");
                    toastUi("APK tidak valid");
                }
            }
        });
    }

    private PatcherCore.InputSupplier inputSupplier(final Uri uri) {
        return new PatcherCore.InputSupplier() {
            @Override
            public InputStream open() throws IOException {
                InputStream in = getContentResolver().openInputStream(uri);
                if (in == null) {
                    throw new IOException("Tidak bisa membuka APK sumber.");
                }
                return in;
            }
        };
    }

    private void startPatch() {
        if (inputUri == null || !inputValid || busy) {
            return;
        }
        final Uri in = inputUri;
        final String difficulty = selectedDifficulty();
        // Snapshot tujuan saat Patch ditekan; folder pilihan opsional,
        // tanpa folder pun Patch langsung jalan ke Download otomatis.
        final Uri treeUri = outputTreeUri;
        final String treeLabel = outputTreeLabel;
        final String destination = treeUri == null
                ? AtomicOutputCommitter.DEFAULT_RELATIVE_PATH : treeLabel;
        setBusy(true, "Mem-patch… jangan tutup aplikasi.");
        progressBar.setProgress(0);
        executor.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    File serverPackage = ServerPackage.ensureCached(
                            new File(getFilesDir(), "server-cache"),
                            serverListener());
                    String where = runPatchWithFallback(
                            in, difficulty, treeUri, treeLabel, serverPackage);
                    setBusyUi(false, "Selesai: " + where
                            + " — uninstall APK lama, lalu pasang hasil ini.");
                    toastUi("Patch selesai");
                } catch (final SecurityException e) {
                    appendLogUi("Patch gagal: izin ditolak Android (" + messageOf(e)
                            + "). Hasil lama tidak ditimpa. Coba lagi; bila tetap "
                            + "ditolak, hapus " + OUTPUT_NAME + " lama di "
                            + destination + " lalu patch ulang.");
                    setBusyUi(false, "Patch gagal: izin ditolak — lihat log.");
                    toastUi("Patch gagal");
                } catch (final Exception e) {
                    appendLogUi("Patch gagal: " + messageOf(e));
                    appendLogUi("Hasil lama tidak ditimpa bila patch belum selesai; "
                            + "berkas sementara dibersihkan.");
                    setBusyUi(false, "Patch gagal — lihat log.");
                    toastUi("Patch gagal");
                }
            }
        });
    }

    /**
     * Tanpa folder pilihan: jalur utama MediaStore
     * Downloads/UniversalPatcher (Android 10+, tanpa izin/pemilih
     * folder). Bila jalur itu tidak tersedia atau ditolak SEBELUM patch
     * menulis apa pun, otomatis pakai folder aplikasi. Kegagalan di
     * tengah patch tidak diulang diam-diam.
     *
     * Dengan folder pilihan (SAF): hasil ditulis ke folder itu saja.
     * Bila folder itu tidak bisa dipakai, patch berhenti dengan pesan
     * jelas — tidak diam-diam dialihkan ke Download.
     *
     * @return lokasi hasil untuk ditampilkan ke pengguna
     */
    private String runPatchWithFallback(Uri in, String difficulty,
            Uri treeUri, String treeLabel, File serverPackage) throws Exception {
        if (treeUri != null) {
            try {
                return runPatch(new SafTarget(treeUri, treeLabel), in, difficulty, serverPackage);
            } catch (OutputUnavailable e) {
                throw new IOException("Folder pilihan \"" + treeLabel
                        + "\" tidak bisa dipakai: " + messageOf(e)
                        + " Hasil lama tidak ditimpa. Pilih folder lain atau "
                        + "tekan \"Download otomatis\", lalu patch lagi.", e);
            }
        }
        if (Build.VERSION.SDK_INT >= 29) {
            try {
                return runPatch(new MediaStoreTarget(), in, difficulty, serverPackage);
            } catch (OutputUnavailable e) {
                appendLogUi("Folder Download/UniversalPatcher tidak bisa dipakai ("
                        + messageOf(e) + "). Otomatis memakai folder aplikasi.");
            }
        } else {
            appendLogUi("Android versi lama: hasil ditulis ke folder aplikasi.");
        }
        return runPatch(new FileTarget(), in, difficulty, serverPackage);
    }

    /** Kegagalan menyiapkan output sebelum patch dimulai (boleh fallback). */
    private static final class OutputUnavailable extends Exception {
        OutputUnavailable(String message, Throwable cause) {
            super(message, cause);
        }
    }

    private String runPatch(OutputTarget target, Uri in, String difficulty,
            File serverPackage)
            throws Exception {
        Uri temporary = null;
        boolean patchStarted = false;
        try {
            recoverOutputState(target);
            temporary = target.createTemporary();
            final Uri temporaryOutput = temporary;
            appendLogUi("Menulis hasil sementara di " + target.describe()
                    + " sebagai " + displayName(temporaryOutput) + ".");
            patchStarted = true;
            PatcherCore.Result result = PatcherCore.patch(
                    inputSupplier(in),
                    new PatcherCore.OutputSupplier() {
                        @Override
                        public OutputStream open() throws IOException {
                            return target.openTemporary(temporaryOutput);
                        }
                    },
                    new AndroidPatchAssets(serverPackage),
                    getCacheDir(),
                    listener(),
                    optionsWithDifficulty(difficulty));
            target.prepareForCommit(temporaryOutput);
            // Daftar (bukan peta nama) agar salinan ganda bernama sama
            // dari provider SAF tetap terlihat dan ikut dibersihkan.
            List<Child> children = target.listChildren();
            Uri previous = null;
            Uri staleBackup = null;
            for (Child child : children) {
                if (child.uri.equals(temporaryOutput)) {
                    continue;
                }
                if (AtomicOutputCommitter.isOutputName(child.name)) {
                    if (previous == null) {
                        previous = child.uri;
                    } else if (deleteQuietly(target, child.uri)) {
                        // Salinan ganda output lama: satu salinan tetap
                        // dipertahankan sebagai "previous" untuk rollback,
                        // sisanya dibuang sebelum commit agar nama akhir
                        // bebas dan tidak ditomori provider.
                        appendLogUi("Salinan ganda hasil lama dibersihkan di "
                                + target.describe() + ".");
                    }
                } else if (AtomicOutputCommitter.isBackupName(child.name)) {
                    if (staleBackup == null) {
                        staleBackup = child.uri;
                    } else {
                        deleteQuietly(target, child.uri);
                    }
                }
            }
            AtomicOutputCommitter.CommitResult<Uri> committed =
                    AtomicOutputCommitter.commit(
                            target.store(),
                            temporaryOutput,
                            previous,
                            staleBackup,
                            OUTPUT_NAME,
                            BACKUP_NAME);
            temporary = null;
            // Bersihkan sisa sementara/cadangan bernomor dari provider.
            cleanupLeftovers(target, committed.output);
            appendLogUi((committed.replacedPrevious
                    ? "Hasil lama ditimpa: " : "Hasil dibuat: ")
                    + target.describe() + "/" + OUTPUT_NAME
                    + " (" + result.outputBytes + " byte).");
            if (!committed.backupDeleted) {
                appendLogUi("Peringatan: cadangan sementara belum terhapus di "
                        + target.describe() + "; akan dibersihkan patch berikutnya.");
            }
            return target.describe() + "/" + OUTPUT_NAME;
        } catch (Exception e) {
            if (temporary != null) {
                // Hapus berkas sementara apa pun namanya (termasuk bernomor).
                deleteQuietly(target, temporary);
            }
            if (!patchStarted && !(e instanceof OutputUnavailable)) {
                throw new OutputUnavailable(messageOf(e), e);
            }
            throw e;
        }
    }

    /**
     * Pulihkan sisa proses terputus: berkas sementara (termasuk bernomor
     * dan nama lama tersembunyi) dihapus; cadangan tanpa output tetap
     * dipulihkan menjadi output; cadangan bersama output dihapus.
     */
    private void recoverOutputState(OutputTarget target) throws Exception {
        List<Child> children = target.listChildren();
        List<Uri> backups = new ArrayList<Uri>();
        boolean hasOutput = false;
        for (Child child : children) {
            if (AtomicOutputCommitter.isTemporaryName(child.name)) {
                deleteQuietly(target, child.uri);
                appendLogUi("Berkas sementara sisa dibersihkan: " + child.name);
            } else if (AtomicOutputCommitter.isBackupName(child.name)) {
                backups.add(child.uri);
            } else if (AtomicOutputCommitter.isOutputName(child.name)) {
                hasOutput = true;
            }
        }
        AtomicOutputCommitter.Recovery recovery = AtomicOutputCommitter.recoveryFor(
                hasOutput, !backups.isEmpty());
        if (recovery == AtomicOutputCommitter.Recovery.RESTORE_BACKUP) {
            target.store().rename(backups.remove(0), OUTPUT_NAME);
            appendLogUi("Hasil lama dipulihkan dari cadangan sementara.");
        }
        for (Uri backup : backups) {
            deleteQuietly(target, backup);
        }
    }

    private void cleanupLeftovers(OutputTarget target, Uri keep) {
        try {
            for (Child child : target.listChildren()) {
                if (AtomicOutputCommitter.isLeftoverName(child.name)
                        && !child.uri.equals(keep)) {
                    deleteQuietly(target, child.uri);
                    appendLogUi("Sisa sementara dibersihkan: " + child.name);
                }
            }
        } catch (Exception ignored) {
            // Hasil sudah terpasang; sisa dibersihkan pada patch berikutnya.
        }
    }

    /** @return true bila berkas sudah tidak ada sesudah usaha hapus */
    private boolean deleteQuietly(OutputTarget target, Uri item) {
        try {
            if (target.store().exists(item)) {
                target.store().delete(item);
            }
            return !target.store().exists(item);
        } catch (Exception ignored) {
            // Pembersihan tidak boleh menutupi penyebab kegagalan utama.
            return false;
        }
    }

    // ------------------------------------------------------------------
    // Target output (Download otomatis, folder pilihan SAF, folder app)
    // ------------------------------------------------------------------

    /** Satu berkas di folder hasil; nama sama boleh muncul lebih sekali. */
    private static final class Child {
        final String name;
        final Uri uri;

        Child(String name, Uri uri) {
            this.name = name;
            this.uri = uri;
        }
    }

    private interface OutputTarget {
        /** Lokasi untuk pengguna, mis. "Download/UniversalPatcher". */
        String describe();

        /** Berkas yang ada di folder hasil (termasuk nama ganda). */
        List<Child> listChildren() throws Exception;

        /** Buat berkas sementara; nama dari provider diterima apa adanya. */
        Uri createTemporary() throws Exception;

        OutputStream openTemporary(Uri temporary) throws IOException;

        /** Tandai berkas sementara selesai ditulis sebelum commit. */
        void prepareForCommit(Uri temporary) throws Exception;

        AtomicOutputCommitter.Store<Uri> store();
    }

    /**
     * MediaStore Downloads (Android 10+): menulis ke subfolder
     * Download/UniversalPatcher tanpa izin apa pun dan tanpa pemilih
     * folder — root Download tidak pernah diminta.
     */
    private final class MediaStoreTarget implements OutputTarget {
        private final Uri collection =
                MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);

        @Override
        public String describe() {
            return AtomicOutputCommitter.DEFAULT_RELATIVE_PATH;
        }

        @Override
        public List<Child> listChildren() throws IOException {
            List<Child> children = new ArrayList<Child>();
            Cursor cursor = null;
            try {
                cursor = getContentResolver().query(collection,
                        new String[]{MediaStore.MediaColumns._ID,
                                MediaStore.MediaColumns.DISPLAY_NAME,
                                MediaStore.MediaColumns.RELATIVE_PATH},
                        MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ?",
                        new String[]{AtomicOutputCommitter.DEFAULT_RELATIVE_PATH + "%"},
                        null);
                if (cursor == null) {
                    throw new IOException("Tidak bisa membaca folder "
                            + describe() + ".");
                }
                while (cursor.moveToNext()) {
                    String relative = cursor.getString(2);
                    if (relative == null) {
                        continue;
                    }
                    String normalized = relative.endsWith("/")
                            ? relative.substring(0, relative.length() - 1) : relative;
                    if (!AtomicOutputCommitter.DEFAULT_RELATIVE_PATH.equals(normalized)) {
                        continue;
                    }
                    String name = cursor.getString(1);
                    if (name != null) {
                        children.add(new Child(name, ContentUris.withAppendedId(
                                collection, cursor.getLong(0))));
                    }
                }
            } catch (SecurityException e) {
                throw new IOException("Izin membaca " + describe()
                        + " ditolak Android.", e);
            } finally {
                if (cursor != null) {
                    cursor.close();
                }
            }
            return children;
        }

        @Override
        public Uri createTemporary() throws IOException {
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, TEMP_NAME);
            values.put(MediaStore.MediaColumns.MIME_TYPE, APK_MIME);
            values.put(MediaStore.MediaColumns.RELATIVE_PATH,
                    AtomicOutputCommitter.DEFAULT_RELATIVE_PATH);
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            Uri created;
            try {
                created = getContentResolver().insert(collection, values);
            } catch (SecurityException e) {
                throw new IOException("Izin menulis ke " + describe()
                        + " ditolak Android.", e);
            }
            if (created == null) {
                throw new IOException("Android menolak membuat berkas sementara di "
                        + describe() + ".");
            }
            // Nama bernomor dari provider diterima; Uri-nya yang dilacak.
            String actual = displayName(created);
            if (!TEMP_NAME.equals(actual)) {
                appendLogUi("Android memberi nama sementara \"" + actual
                        + "\"; tetap dipakai dan dibersihkan sesudah selesai.");
            }
            return created;
        }

        @Override
        public OutputStream openTemporary(Uri temporary) throws IOException {
            OutputStream stream = getContentResolver().openOutputStream(temporary, "wt");
            if (stream == null) {
                throw new IOException("Tidak bisa membuka berkas hasil sementara.");
            }
            return stream;
        }

        @Override
        public void prepareForCommit(Uri temporary) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.IS_PENDING, 0);
            getContentResolver().update(temporary, values, null, null);
        }

        @Override
        public AtomicOutputCommitter.Store<Uri> store() {
            return new AtomicOutputCommitter.Store<Uri>() {
                @Override
                public boolean exists(Uri item) {
                    Cursor cursor = null;
                    try {
                        cursor = getContentResolver().query(item,
                                new String[]{MediaStore.MediaColumns._ID},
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
                public void delete(Uri item) throws IOException {
                    int deleted;
                    try {
                        deleted = getContentResolver().delete(item, null, null);
                    } catch (SecurityException e) {
                        throw new IOException("Izin menghapus " + displayName(item)
                                + " ditolak Android.", e);
                    }
                    if (deleted == 0 && exists(item)) {
                        throw new IOException("Tidak bisa menghapus "
                                + displayName(item) + ".");
                    }
                }

                @Override
                public Uri rename(Uri item, String newName) throws IOException {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, newName);
                    values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    int updated;
                    try {
                        updated = getContentResolver().update(item, values, null, null);
                    } catch (SecurityException e) {
                        throw new IOException("Izin mengganti nama menjadi " + newName
                                + " ditolak Android.", e);
                    }
                    if (updated == 0) {
                        throw new IOException("Android menolak mengganti nama menjadi "
                                + newName + ".");
                    }
                    String actual = displayName(item);
                    if (OUTPUT_NAME.equals(newName) && !OUTPUT_NAME.equals(actual)) {
                        // Hanya nama akhir yang wajib persis. Nama bernomor
                        // di sini berarti ada berkas lama milik aplikasi
                        // lain yang tidak bisa ditimpa patcher ini.
                        throw new IOException("Android mengubah nama hasil menjadi \""
                                + actual + "\" karena " + OUTPUT_NAME + " lama di "
                                + describe() + " bukan milik patcher ini. Hapus "
                                + "berkas lama itu sekali lewat pengelola berkas, "
                                + "lalu patch lagi.");
                    }
                    if (!newName.equals(actual)) {
                        appendLogUi("Android memberi nama \"" + actual
                                + "\" untuk berkas sementara/cadangan; tetap dipakai.");
                    }
                    return item;
                }
            };
        }
    }

    /**
     * Folder pilihan pengguna lewat SAF OpenDocumentTree (opsional).
     * Tanpa AndroidX: semua lewat DocumentsContract. Berkas sementara
     * dibuat di folder itu, hasil akhir tetap ff22lan-patched.apk dan
     * menimpa hasil lama lewat urutan cadangan yang sama seperti jalur
     * otomatis. Nama bernomor dari provider untuk sementara/cadangan
     * diterima dan dilacak lewat Uri hasil create/rename; hanya nama
     * akhir yang wajib persis — bila provider menomori nama akhir,
     * berkas sementara dibersihkan (atau cadangan dipertahankan) dan
     * commit gagal dengan pesan jelas, bukan meninggalkan salinan
     * bernomor.
     */
    private final class SafTarget implements OutputTarget {
        private final Uri treeUri;
        private final String label;
        private final Uri parentDocumentUri;

        SafTarget(Uri treeUri, String label) {
            this.treeUri = treeUri;
            this.label = (label == null || label.length() == 0)
                    ? "folder pilihan" : label;
            this.parentDocumentUri = DocumentsContract.buildDocumentUriUsingTree(
                    treeUri, DocumentsContract.getTreeDocumentId(treeUri));
        }

        @Override
        public String describe() {
            return label;
        }

        @Override
        public List<Child> listChildren() throws IOException {
            List<Child> children = new ArrayList<Child>();
            Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(
                    treeUri, DocumentsContract.getTreeDocumentId(treeUri));
            Cursor cursor = null;
            try {
                cursor = getContentResolver().query(childrenUri,
                        new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                                DocumentsContract.Document.COLUMN_MIME_TYPE},
                        null, null, null);
                if (cursor == null) {
                    throw new IOException("Tidak bisa membaca folder pilihan \""
                            + label + "\".");
                }
                while (cursor.moveToNext()) {
                    String documentId = cursor.getString(0);
                    String name = cursor.getString(1);
                    String mimeType = cursor.getString(2);
                    if (documentId == null || name == null
                            || DocumentsContract.Document.MIME_TYPE_DIR
                                    .equals(mimeType)) {
                        continue;
                    }
                    children.add(new Child(name,
                            DocumentsContract.buildDocumentUriUsingTree(
                                    treeUri, documentId)));
                }
            } catch (SecurityException e) {
                throw new IOException("Izin membaca folder pilihan \"" + label
                        + "\" ditolak Android.", e);
            } finally {
                if (cursor != null) {
                    cursor.close();
                }
            }
            return children;
        }

        @Override
        public Uri createTemporary() throws IOException {
            Uri created;
            try {
                created = DocumentsContract.createDocument(getContentResolver(),
                        parentDocumentUri, APK_MIME, TEMP_NAME);
            } catch (SecurityException e) {
                throw new IOException("Izin menulis ke folder pilihan \"" + label
                        + "\" ditolak Android.", e);
            } catch (FileNotFoundException e) {
                throw new IOException("Folder pilihan \"" + label
                        + "\" tidak ditemukan lagi.", e);
            }
            if (created == null) {
                throw new IOException("Android menolak membuat berkas sementara "
                        + "di folder pilihan \"" + label + "\".");
            }
            // Nama bernomor dari provider diterima; Uri-nya yang dilacak.
            String actual = displayName(created);
            if (!TEMP_NAME.equals(actual)) {
                appendLogUi("Penyedia folder memberi nama sementara \"" + actual
                        + "\"; tetap dipakai dan dibersihkan sesudah selesai.");
            }
            return created;
        }

        @Override
        public OutputStream openTemporary(Uri temporary) throws IOException {
            OutputStream stream;
            try {
                stream = getContentResolver().openOutputStream(temporary, "wt");
            } catch (FileNotFoundException truncateUnsupported) {
                // Sebagian provider tidak menerima mode "wt"; berkas
                // sementara baru dibuat dan masih kosong, jadi mode
                // tulis biasa tetap aman.
                stream = getContentResolver().openOutputStream(temporary);
            }
            if (stream == null) {
                throw new IOException("Tidak bisa membuka berkas hasil sementara "
                        + "di folder pilihan \"" + label + "\".");
            }
            return stream;
        }

        @Override
        public void prepareForCommit(Uri temporary) throws Exception {
            if (!store().exists(temporary)) {
                throw new IOException("Berkas hasil sementara hilang dari folder "
                        + "pilihan \"" + label + "\" sebelum selesai.");
            }
        }

        @Override
        public AtomicOutputCommitter.Store<Uri> store() {
            return new AtomicOutputCommitter.Store<Uri>() {
                @Override
                public boolean exists(Uri item) {
                    Cursor cursor = null;
                    try {
                        cursor = getContentResolver().query(item,
                                new String[]{DocumentsContract.Document
                                        .COLUMN_DOCUMENT_ID},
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
                public void delete(Uri item) throws IOException {
                    boolean deleted;
                    try {
                        deleted = DocumentsContract.deleteDocument(
                                getContentResolver(), item);
                    } catch (SecurityException e) {
                        throw new IOException("Izin menghapus " + displayName(item)
                                + " di folder pilihan ditolak Android.", e);
                    } catch (FileNotFoundException e) {
                        return; // Sudah hilang: tujuan tercapai.
                    }
                    if (!deleted && exists(item)) {
                        throw new IOException("Tidak bisa menghapus "
                                + displayName(item) + " di folder pilihan.");
                    }
                }

                @Override
                public Uri rename(Uri item, String newName) throws IOException {
                    String beforeName = displayName(item);
                    Uri renamed;
                    try {
                        renamed = DocumentsContract.renameDocument(
                                getContentResolver(), item, newName);
                    } catch (SecurityException e) {
                        throw new IOException("Izin mengganti nama menjadi "
                                + newName + " di folder pilihan ditolak "
                                + "Android.", e);
                    } catch (FileNotFoundException e) {
                        throw new IOException("Berkas " + beforeName
                                + " hilang dari folder pilihan sebelum diganti "
                                + "nama menjadi " + newName + ".", e);
                    } catch (UnsupportedOperationException e) {
                        throw new IOException("Penyedia folder pilihan \"" + label
                                + "\" tidak mendukung ganti nama berkas, jadi "
                                + "hasil tidak bisa ditimpa secara atomik di "
                                + "sana. Pilih folder lain atau pakai Download "
                                + "otomatis.", e);
                    }
                    if (renamed == null) {
                        throw new IOException("Android menolak mengganti nama "
                                + "menjadi " + newName + " di folder pilihan.");
                    }
                    String actual = displayName(renamed);
                    if (newName.equals(actual)
                            || actual.startsWith("content://")) {
                        // Nama tak terbaca dari provider bukan bukti nama
                        // berubah; jangan hapus hasil yang mungkin sudah
                        // terpasang persis.
                        return renamed;
                    }
                    if (!OUTPUT_NAME.equals(newName)) {
                        // Nama sementara/cadangan bernomor dari provider
                        // diterima; Uri hasil rename yang dilacak untuk
                        // rollback/penghapusan.
                        appendLogUi("Penyedia folder memberi nama \"" + actual
                                + "\" untuk berkas sementara/cadangan; tetap "
                                + "dipakai.");
                        return renamed;
                    }
                    // Nama akhir wajib persis. Provider menomorinya karena
                    // nama itu masih terisi berkas lain: jangan tinggalkan
                    // salinan bernomor dan jangan korbankan cadangan.
                    if (AtomicOutputCommitter.isBackupName(beforeName)
                            || beforeName.startsWith("content://")) {
                        // Cadangan (atau nama asal tak terbaca, bisa jadi
                        // cadangan): pertahankan, jangan dihapus.
                        renameQuietly(renamed, BACKUP_NAME);
                        throw new IOException("Nama hasil akhir berubah menjadi \""
                                + actual + "\" karena " + OUTPUT_NAME
                                + " lain masih ada di folder pilihan \"" + label
                                + "\". Cadangan hasil lama dipertahankan sebagai "
                                + BACKUP_NAME + "; pindahkan/hapus berkas "
                                + "penghalang itu dulu, baru patch lagi.");
                    }
                    if (!deleteQuietly(SafTarget.this, renamed)) {
                        renameQuietly(renamed, TEMP_NAME);
                    }
                    throw new IOException("Nama hasil akhir berubah menjadi \""
                            + actual + "\" karena " + OUTPUT_NAME
                            + " lain masih ada di folder pilihan \"" + label
                            + "\". Berkas sementara dibersihkan dan hasil lama "
                            + "dipulihkan bila ada; hapus berkas penghalang itu "
                            + "lalu patch lagi.");
                }

                private void renameQuietly(Uri item, String newName) {
                    try {
                        DocumentsContract.renameDocument(
                                getContentResolver(), item, newName);
                    } catch (Exception ignored) {
                        // Nama cadangan/sementara bernomor tetap dikenali
                        // dan dibersihkan/dipulihkan patch berikutnya.
                    }
                }
            };
        }
    }

    /**
     * Cadangan otomatis bila MediaStore tidak bisa dipakai: folder
     * aplikasi (Android/data/<paket>/files/Download/UniversalPatcher),
     * tetap tanpa pemilih folder dan tanpa izin.
     */
    private final class FileTarget implements OutputTarget {
        private final File dir;

        FileTarget() throws IOException {
            File base = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (base == null) {
                base = getFilesDir();
            }
            dir = new File(base, "UniversalPatcher");
            if (!dir.isDirectory() && !dir.mkdirs()) {
                throw new IOException("Tidak bisa membuat folder hasil " + dir + ".");
            }
        }

        @Override
        public String describe() {
            return dir.getAbsolutePath();
        }

        @Override
        public List<Child> listChildren() {
            List<Child> children = new ArrayList<Child>();
            File[] files = dir.listFiles();
            if (files != null) {
                for (File file : files) {
                    if (file.isFile()) {
                        children.add(new Child(file.getName(), Uri.fromFile(file)));
                    }
                }
            }
            return children;
        }

        @Override
        public Uri createTemporary() throws IOException {
            File temp = new File(dir, TEMP_NAME);
            if (temp.exists() && !temp.delete()) {
                throw new IOException("Tidak bisa membersihkan berkas sementara lama.");
            }
            if (!temp.createNewFile()) {
                throw new IOException("Tidak bisa membuat berkas sementara di "
                        + describe() + ".");
            }
            return Uri.fromFile(temp);
        }

        @Override
        public OutputStream openTemporary(Uri temporary) throws IOException {
            return new java.io.FileOutputStream(new File(temporary.getPath()));
        }

        @Override
        public void prepareForCommit(Uri temporary) {
            // Berkas biasa tidak punya status pending.
        }

        @Override
        public AtomicOutputCommitter.Store<Uri> store() {
            return new AtomicOutputCommitter.Store<Uri>() {
                @Override
                public boolean exists(Uri item) {
                    return new File(item.getPath()).exists();
                }

                @Override
                public void delete(Uri item) throws IOException {
                    File file = new File(item.getPath());
                    if (file.exists() && !file.delete()) {
                        throw new IOException("Tidak bisa menghapus "
                                + file.getName() + ".");
                    }
                }

                @Override
                public Uri rename(Uri item, String newName) throws IOException {
                    File from = new File(item.getPath());
                    File to = new File(dir, newName);
                    if (to.exists() && !to.delete()) {
                        throw new IOException("Tidak bisa menimpa " + newName + ".");
                    }
                    if (!from.renameTo(to)) {
                        throw new IOException("Tidak bisa mengganti nama menjadi "
                                + newName + ".");
                    }
                    return Uri.fromFile(to);
                }
            };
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

    private ServerPackage.Listener serverListener() {
        final PatcherCore.Listener base = listener();
        return new ServerPackage.Listener() {
            @Override
            public void onProgress(int percent, String message) {
                base.onProgress(percent, message);
            }

            @Override
            public void onLog(String message) {
                base.onLog(message);
            }
        };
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
        private final File serverPackage;

        AndroidPatchAssets(File serverPackage) {
            this.serverPackage = serverPackage;
        }

        @Override
        public InputStream openClasses3Dex() throws IOException {
            return assets.open("patch/classes3.dex");
        }

        @Override
        public List<String> listOverlay() throws IOException {
            List<String> out = new ArrayList<String>();
            collect("patch/ff22patch", "", out);
            // Server lengkap hasil unduhan/cache masuk sebagai berkas
            // overlay yang sama seperti saat masih tertanam.
            if (!out.contains(ServerPackage.FILE_NAME)) {
                out.add(ServerPackage.FILE_NAME);
            }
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
            if (ServerPackage.FILE_NAME.equals(relativeName)) {
                return new FileInputStream(serverPackage);
            }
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
        if ("file".equals(uri.getScheme())) {
            return new File(uri.getPath()).getName();
        }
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
        // Folder opsional tidak ikut menentukan aktifnya Patch.
        pickFolderButton.setEnabled(!busy);
        resetFolderButton.setEnabled(!busy);
        startButton.setEnabled(!busy && inputUri != null && inputValid);
        // Bagikan log tidak ikut dikunci kesibukan patch.
        if (shareLogButton != null) {
            shareLogButton.setEnabled(!logExportBusy);
        }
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
