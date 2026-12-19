package id.hozinking.ff22lanpatcher;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.content.res.AssetManager;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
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
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ListView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.TimeUnit;

import org.json.JSONArray;
import org.json.JSONObject;

import id.hozinking.ff22lanpatcher.core.AccountIdChange;
import id.hozinking.ff22lanpatcher.core.ApkScan;
import id.hozinking.ff22lanpatcher.core.AtomicOutputCommitter;
import id.hozinking.ff22lanpatcher.core.PatcherCore;
import id.hozinking.ff22lanpatcher.core.RootOverlay;
import id.hozinking.ff22lanpatcher.core.ServerPackage;
import id.hozinking.ff22lanpatcher.core.WorkLanes;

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
    private static final int REQ_UNINSTALL_GAME = 4;
    /** Paket game terpatch yang dicopot saat kembalikan total ke awal. */
    private static final String GAME_PACKAGE = "com.smokeydev.ff22lan";
    /** SHA-256 APK FF22LAN asli yang dikenal (sama dengan modul). */
    private static final String ORIGINAL_APK_SHA256 =
            "db3f4498494c8e2b48eb4481a23fa1335f682848b4020dc879ee61ba35d02c02";
    /** Log lengkap game hasil patch; ditulis game, bukan patcher ini. */
    private static final String LOG_NAME = "ff22-full.log";
    private static final String LOG_RELATIVE_PATH = "Download/FF22LAN";
    private static final String PREFS_NAME = "universal_patcher";
    private static final String PREF_THEME_MODE = "theme_mode";
    private static final String THEME_SYSTEM = "system";
    private static final String THEME_DARK = "dark";
    private static final String THEME_LIGHT = "light";
    private static final String PREF_OUTPUT_TREE_URI = "output_tree_uri";
    private static final String PREF_OUTPUT_TREE_LABEL = "output_tree_label";
    private static final String PREF_PENDING_ORIGINAL_URI =
            "pending_original_uri";
    private static final String OUTPUT_NAME = AtomicOutputCommitter.OUTPUT_NAME;
    private static final String TEMP_NAME = AtomicOutputCommitter.TEMP_NAME;
    private static final String BACKUP_NAME = AtomicOutputCommitter.BACKUP_NAME;
    private static final String APK_MIME =
            "application/vnd.android.package-archive";

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    // Jalur kerja terpisah: validasi APK tidak mengunci UI dan
    // tidak membuat Mode Root antre di belakangnya. Tidak ada
    // sistem kunci tombol: semua tombol selalu bisa dipencet.
    private final WorkLanes lanes = new WorkLanes();

    private Uri inputUri;
    private boolean inputValid;
    /** APK terpilih terbukti asli (bukan hasil patch). */
    private boolean inputIsOriginal;
    /** Sesudah APK asli dipilih+valid, langsung tampilkan konfirmasi reset. */
    private boolean pendingResetPick;
    /** APK asli yang menunggu dipasang sesudah game terpatch dicopot. */
    private Uri pendingInstallOriginalUri;
    private boolean installLaunchAttempted;
    /** Nomor urut pemeriksaan APK; hasil lama diabaikan. */
    private int validationSeq;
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
    private Button minimalPatchButton;
    private Button minimalGmPatchButton;
    private Button startButton;
    private Button shareLogButton;
    private Button resetButton;
    private Button rootApplyButton;
    private Button rootRollbackButton;
    private EditText idInput;
    private Button idChangeButton;
    private boolean logExportBusy;
    private RadioGroup difficultyGroup;
    private ScrollView pageScroll;
    private LinearLayout rootLayout;
    private TextView statusAnchor;
    private Button themeButton;
    private String themeMode = THEME_SYSTEM;
    private boolean darkMode;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        loadThemeMode();

        // Satu kolom yang scroll penuh: tidak ada kontrol yang
        // terjepit/clipped di layar kecil atau font besar. Hierarki:
        // 1 Pilih APK -> 2 Patch (Minimal+Mabar satu-satunya tombol
        // utama beraksen) -> Status/Log -> Lainnya. Warna aksen
        // tunggal dari identitas ikon (#0A1226), tanpa gradien/glow.
        pageScroll = new ScrollView(this);
        pageScroll.setFillViewport(true);
        pageScroll.setClipToPadding(false);
        pageScroll.setVerticalScrollBarEnabled(true);
        pageScroll.setBackgroundColor(colorBackground());

        rootLayout = new LinearLayout(this);
        rootLayout.setOrientation(LinearLayout.VERTICAL);
        applyContentPadding();
        pageScroll.addView(rootLayout, new ScrollView.LayoutParams(
                ScrollView.LayoutParams.MATCH_PARENT,
                ScrollView.LayoutParams.WRAP_CONTENT));
        LinearLayout root = rootLayout;

        TextView title = new TextView(this);
        title.setTag("text-primary");
        title.setText("Universal Patcher");
        title.setTextSize(24);
        title.setTypeface(title.getTypeface(), android.graphics.Typeface.BOLD);
        title.setTextColor(colorTextPrimary());
        root.addView(title);

        TextView subtitle = new TextView(this);
        subtitle.setTag("text-muted");
        subtitle.setText("Untuk APK FF22LAN asli 1.70.0. Uninstall APK lama "
                + "sebelum memasang hasil patch.");
        subtitle.setTextSize(14);
        subtitle.setTextColor(colorTextMuted());
        subtitle.setLineSpacing(0, 1.15f);
        subtitle.setPadding(0, dp(6), 0, 0);
        root.addView(subtitle);

        themeButton = new Button(this);
        styleSecondary(themeButton, false);
        themeButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                cycleThemeMode();
            }
        });
        root.addView(themeButton, fullWidth(16));
        root.addView(hint("Ketuk untuk berganti: ikuti sistem, gelap, "
                + "lalu terang. Pilihan tersimpan."));

        root.addView(sectionLabel("1. Pilih APK", 28));

        pickInputButton = new Button(this);
        pickInputButton.setText("Pilih APK asli");
        styleSecondary(pickInputButton, false);
        pickInputButton.setTextSize(16);
        pickInputButton.setMinHeight(dp(56));
        // Kas 19 Des: picker sendiri, jangan DocumentsUI kosong.
        pickInputButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showInternalPicker("/storage/emulated/0/Download");
            }
        });
        root.addView(pickInputButton, fullWidth(10));
        Button systemPickButton = new Button(this);
        systemPickButton.setText("Pemilih sistem (cadangan)");
        styleSecondary(systemPickButton, false);
        systemPickButton.setOnClickListener(new View.OnClickListener() {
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
        root.addView(systemPickButton, fullWidth(8));

        inputLabel = new TextView(this);
        inputLabel.setTag("text-secondary");
        inputLabel.setText("APK: belum dipilih");
        inputLabel.setTextSize(14);
        inputLabel.setTextColor(colorTextSecondary());
        inputLabel.setPadding(0, dp(10), 0, 0);
        root.addView(inputLabel);

        destinationLabel = new TextView(this);
        destinationLabel.setTag("text-muted");
        destinationLabel.setTextSize(13);
        destinationLabel.setTextColor(colorTextMuted());
        destinationLabel.setLineSpacing(0, 1.15f);
        destinationLabel.setPadding(0, dp(4), 0, 0);
        root.addView(destinationLabel);

        // Opsi sekunder, bukan langkah wajib: Patch tetap aktif sesudah
        // APK dipilih walau folder ini tidak pernah disentuh. Ditumpuk
        // penuh-lebar agar teksnya tidak sempit/clipped.
        pickFolderButton = new Button(this);
        pickFolderButton.setText("Folder hasil lain (opsional)");
        styleSecondary(pickFolderButton, false);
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
        root.addView(pickFolderButton, fullWidth(12));

        resetFolderButton = new Button(this);
        resetFolderButton.setText("Pakai Download otomatis");
        styleSecondary(resetFolderButton, false);
        resetFolderButton.setVisibility(View.GONE);
        resetFolderButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                clearOutputFolder();
            }
        });
        root.addView(resetFolderButton, fullWidth(8));
        updateDestinationLabel();

        root.addView(sectionLabel("2. Patch", 32));

        // Tombol utama: paling besar, satu-satunya yang beraksen.
        minimalGmPatchButton = new Button(this);
        minimalGmPatchButton.setText("Patch Minimal + Mabar");
        stylePrimary(minimalGmPatchButton);
        minimalGmPatchButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startPatch(2);
                scrollToStatus();
            }
        });
        root.addView(minimalGmPatchButton, fullWidth(10));
        root.addView(hint("Mabar BR Ranked LAN + social + moderasi chat. "
                + "Login asli tetap ada (hapus login tombol di bawah). "
                + "APK hasil patch lama bisa dipilih lagi untuk update "
                + "otomatis. Tanpa unduh server."));

        minimalPatchButton = new Button(this);
        minimalPatchButton.setText("Patch Minimal saja");
        styleSecondary(minimalPatchButton, false);
        minimalPatchButton.setTextSize(16);
        minimalPatchButton.setMinHeight(dp(52));
        minimalPatchButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startPatch(1);
                scrollToStatus();
            }
        });
        root.addView(minimalPatchButton, fullWidth(20));
        root.addView(hint("Hanya menghilangkan login. Hasil patch lama "
                + "bisa di-patch lagi untuk update; mabar yang sudah ada "
                + "dipertahankan."));

        TextView difficultyLabel = new TextView(this);
        difficultyLabel.setTag("text-secondary");
        difficultyLabel.setText("Kesulitan bot training (patch penuh saja)");
        difficultyLabel.setTextSize(14);
        difficultyLabel.setTextColor(colorTextSecondary());
        difficultyLabel.setPadding(0, dp(20), 0, dp(2));
        root.addView(difficultyLabel);

        // Vertikal: tiap pilihan target sentuh penuh, tidak terjepit
        // berdampingan di layar sempit/font besar.
        difficultyGroup = new RadioGroup(this);
        difficultyGroup.setOrientation(RadioGroup.VERTICAL);
        String[] difficultyNames = new String[]{"Diam", "Santai", "Normal", "Brutal"};
        for (int i = 0; i < difficultyNames.length; i++) {
            RadioButton option = new RadioButton(this);
            option.setTag("radio");
            option.setId(100 + i);
            option.setText(difficultyNames[i]);
            option.setTextSize(15);
            option.setTextColor(colorTextPrimary());
            option.setMinHeight(dp(48));
            option.setPadding(dp(4), 0, dp(8), 0);
            difficultyGroup.addView(option, new RadioGroup.LayoutParams(
                    RadioGroup.LayoutParams.MATCH_PARENT,
                    RadioGroup.LayoutParams.WRAP_CONTENT));
        }
        difficultyGroup.check(102); // Normal
        root.addView(difficultyGroup);

        startButton = new Button(this);
        startButton.setText("Patch Penuh");
        styleSecondary(startButton, false);
        startButton.setTextSize(16);
        startButton.setMinHeight(dp(52));
        startButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startPatch(0);
                scrollToStatus();
            }
        });
        root.addView(startButton, fullWidth(8));
        root.addView(hint("Semua fitur. Server lengkap diunduh sekali, "
                + "lalu tersimpan sebagai cache."));

        root.addView(sectionLabel("3. Mode Root", 32));

        // HP full root: overlay Minimal+Mabar langsung ke folder game
        // terpasang, tanpa patch APK ulang. Login fix tetap dari APK
        // hasil Patch Minimal+Mabar yang sudah terpasang; profil/state
        // tidak disentuh, berkas asli dibackup untuk rollback.
        rootApplyButton = new Button(this);
        rootApplyButton.setText("Terapkan overlay via Root");
        styleSecondary(rootApplyButton, false);
        rootApplyButton.setTextSize(16);
        rootApplyButton.setMinHeight(dp(52));
        rootApplyButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                confirmRootApply();
                scrollToStatus();
            }
        });
        root.addView(rootApplyButton, fullWidth(10));
        root.addView(hint("Tanpa patch APK ulang. Game dimatikan, "
                + "berkas server asli dibackup, hash diverifikasi. "
                + "Profil dan state tidak disentuh."));

        rootRollbackButton = new Button(this);
        rootRollbackButton.setText("Rollback Root");
        styleSecondary(rootRollbackButton, false);
        rootRollbackButton.setTextSize(16);
        rootRollbackButton.setMinHeight(dp(52));
        rootRollbackButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                confirmRootRollback();
                scrollToStatus();
            }
        });
        root.addView(rootRollbackButton, fullWidth(20));
        root.addView(hint("Kembalikan berkas server dari backup root "
                + "terakhir, persis seperti sebelum overlay."));

        // Ganti ID akun yang tampil (mis. 12345678) via root:
        // database lokal + identitas social diganti konsisten,
        // profil permanen tidak disentuh jadi game tetap jalan
        // dan APK ori tetap menerima profil yang sama.
        idInput = new EditText(this);
        idInput.setText(String.valueOf(AccountIdChange.DEFAULT_UID));
        idInput.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        idInput.setTextSize(16);
        idInput.setSingleLine(true);
        root.addView(idInput, fullWidth(20));
        idChangeButton = new Button(this);
        idChangeButton.setText("Ganti ID akun via Root");
        styleSecondary(idChangeButton, false);
        idChangeButton.setTextSize(16);
        idChangeButton.setMinHeight(dp(52));
        idChangeButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                confirmIdChange();
                scrollToStatus();
            }
        });
        root.addView(idChangeButton, fullWidth(10));
        root.addView(hint("ID tampil diganti di database + social "
                + "sekaligus, profil permanen tidak disentuh. Game "
                + "dimatikan, semua dibackup dulu."));

        statusAnchor = sectionLabel("Status", 32);
        root.addView(statusAnchor);

        progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setMax(100);
        progressBar.setProgress(0);
        progressBar.setProgressTintList(
                android.content.res.ColorStateList.valueOf(colorAccent()));
        root.addView(progressBar, fullWidth(10));

        statusLabel = new TextView(this);
        statusLabel.setTag("text-primary");
        statusLabel.setText("Siap.");
        statusLabel.setTextSize(15);
        statusLabel.setTextColor(colorTextPrimary());
        statusLabel.setLineSpacing(0, 1.15f);
        statusLabel.setPadding(0, dp(8), 0, dp(10));
        root.addView(statusLabel);

        logView = new TextView(this);
        logView.setTag("text-secondary");
        logView.setTextSize(12);
        logView.setTextColor(colorTextSecondary());
        logView.setTypeface(android.graphics.Typeface.MONOSPACE);
        logView.setTextIsSelectable(true);
        logView.setPadding(dp(12), dp(10), dp(12), dp(10));
        logScroll = new ScrollView(this);
        logScroll.setFillViewport(true);
        logScroll.setVerticalScrollBarEnabled(true);
        android.graphics.drawable.GradientDrawable logBg =
                new android.graphics.drawable.GradientDrawable();
        logBg.setColor(colorLogBackground());
        logBg.setCornerRadius(dp(10));
        logBg.setStroke(Math.max(1, dp(1)), colorBorder());
        logScroll.setBackground(logBg);
        logScroll.addView(logView, new ScrollView.LayoutParams(
                ScrollView.LayoutParams.MATCH_PARENT,
                ScrollView.LayoutParams.WRAP_CONTENT));
        // Sentuhan di dalam log menggulir log; di luar log
        // menggulir halaman.
        logScroll.setOnTouchListener(new View.OnTouchListener() {
            @Override
            public boolean onTouch(View v, android.view.MotionEvent event) {
                int action = event.getActionMasked();
                if (action == android.view.MotionEvent.ACTION_DOWN
                        || action == android.view.MotionEvent.ACTION_MOVE) {
                    v.getParent().requestDisallowInterceptTouchEvent(true);
                } else if (action == android.view.MotionEvent.ACTION_UP
                        || action == android.view.MotionEvent.ACTION_CANCEL) {
                    v.getParent().requestDisallowInterceptTouchEvent(false);
                }
                return false;
            }
        });
        LinearLayout.LayoutParams logParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(240));
        root.addView(logScroll, logParams);

        root.addView(sectionLabel("Lainnya", 32));

        // Ekspor log berdiri sendiri: tidak menunggu APK dipilih/patch
        // selesai, jadi tetap aktif walau patch sedang berjalan.
        shareLogButton = new Button(this);
        shareLogButton.setText("Bagikan log");
        styleSecondary(shareLogButton, false);
        shareLogButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                exportLog();
            }
        });
        root.addView(shareLogButton, fullWidth(10));
        root.addView(hint("Log game " + LOG_RELATIVE_PATH + "/" + LOG_NAME
                + " untuk dikirim bila ada masalah."));

        // Kembalikan total ke awal: hapus semua jejak patch dan pasang
        // lagi APK asli. Berdiri sendiri, tidak menunggu Patch.
        resetButton = new Button(this);
        resetButton.setText("Kembalikan total ke awal");
        styleSecondary(resetButton, true);
        resetButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                onResetClicked();
            }
        });
        root.addView(resetButton, fullWidth(20));
        root.addView(hint("Menghapus hasil patch dan mencopot game terpatch, "
                + "lalu memasang lagi APK asli."));

        applyTheme();
        setContentView(pageScroll);
        restoreOutputFolder();
        restorePendingInstall();
        appendLog(outputTreeUri == null
                ? "Patcher siap. Hasil otomatis ke Download/UniversalPatcher/"
                        + OUTPUT_NAME + "; folder lain opsional."
                : "Patcher siap. Hasil ke folder pilihan \"" + outputTreeLabel
                        + "\"/" + OUTPUT_NAME + ".");
    }

    @Override
    protected void onResume() {
        super.onResume();
        // Lanjutan kembalikan total: game terpatch sudah dicopot
        // (lewat dialog sistem/manual) -> pasang APK asli sekarang.
        if (pendingInstallOriginalUri != null && !installLaunchAttempted
                && !isGameInstalled()) {
            launchInstallOriginal(pendingInstallOriginalUri);
        }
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
        if (requestCode == REQ_UNINSTALL_GAME) {
            onUninstallReturned();
            return;
        }
        if (requestCode != REQ_PICK_INPUT) {
            return;
        }
        if (resultCode != RESULT_OK || data == null || data.getData() == null) {
            pendingResetPick = false;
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
        inputIsOriginal = false;
        inputLabel.setText("APK: " + displayName(uri));
        appendLog("APK dipilih: " + displayName(uri));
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
            toastUi("Log sedang dicari");
            return;
        }
        logExportBusy = true;
        appendLog("Mencari log " + LOG_RELATIVE_PATH + "/" + LOG_NAME + "…");
        new Thread(new Runnable() {
            @Override
            public void run() {
                final Uri found = findReadableLog();
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        logExportBusy = false;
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


    // --- Picker berkas internal (root/storage), bukan DocumentsUI ---

    private static String shQuote(String path) {
        return "'" + path.replace("'", "'\\''") + "'";
    }

    /** Baca berkas path langsung; scoped storage menolak -> root cat. */
    private InputStream openFileOrRoot(String path) throws IOException {
        File f = new File(path);
        try {
            if (f.canRead()) {
                return new FileInputStream(f);
            }
        } catch (Exception ignored) {
            // Jatuh ke root di bawah.
        }
        String[][] cmds = rootSuCommands("cat " + shQuote(path));
        for (int i = 0; i < cmds.length; i++) {
            if (i == 3) {
                continue; // varian stdin khusus skrip, bukan cat
            }
            try {
                final Process proc = new ProcessBuilder(cmds[i])
                        .redirectErrorStream(false).start();
                final InputStream in = proc.getInputStream();
                int first = in.read();
                if (first < 0) {
                    proc.destroy();
                    continue;
                }
                return new java.io.SequenceInputStream(
                        new java.io.ByteArrayInputStream(
                                new byte[]{(byte) first}), in) {
                    @Override
                    public void close() throws IOException {
                        super.close();
                        proc.destroy();
                    }
                };
            } catch (Exception ignored) {
                // Coba varian su berikutnya.
            }
        }
        throw new IOException("Tidak bisa membaca berkas: " + path);
    }

    /**
     * Pindai APK rekursif semua storage via root; root ditolak/
     * kosong -> pindai File rekursif Download sebagai cadangan.
     * Hanya .apk yang tampil, terbaru dulu.
     */
    private List<ApkScan.Entry> scanApks() {
        String res = runSuFull(ApkScan.buildScanScript(), 262144);
        List<ApkScan.Entry> found = ApkScan.parseScanOutput(res);
        if (!found.isEmpty()) {
            return found;
        }
        List<ApkScan.Entry> fallback = new ArrayList<ApkScan.Entry>();
        scanApksFile(new File("/storage/emulated/0/Download"),
                fallback, 0);
        scanApksFile(new File("/storage/emulated/0"), fallback, 0);
        // Dedup + urut sama seperti hasil root.
        StringBuilder sb = new StringBuilder();
        for (ApkScan.Entry e : fallback) {
            sb.append(e.size).append('|').append(e.mtime / 1000)
                    .append('|').append(e.path).append('\n');
        }
        return ApkScan.parseScanOutput(sb.toString());
    }

    private void scanApksFile(File dir, List<ApkScan.Entry> out,
            int depth) {
        if (depth > 6 || out.size() >= ApkScan.MAX_RESULTS) {
            return;
        }
        File[] files = dir.listFiles();
        if (files == null) {
            return;
        }
        for (File f : files) {
            if (f.isDirectory()) {
                if (!"Android".equals(f.getName()) || depth > 0) {
                    scanApksFile(f, out, depth + 1);
                }
            } else if (f.getName().toLowerCase().endsWith(".apk")) {
                out.add(new ApkScan.Entry(f.getAbsolutePath(),
                        f.length(), f.lastModified()));
            }
        }
    }

    private void showInternalPicker(final String startDir) {
        final LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(16), dp(8), dp(16), dp(8));
        final TextView pathLabel = new TextView(this);
        pathLabel.setTextSize(13);
        box.addView(pathLabel);
        final EditText search = new EditText(this);
        search.setHint("Saring nama/path…");
        search.setSingleLine(true);
        box.addView(search);
        final ListView list = new ListView(this);
        box.addView(list, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(420)));
        final List<ApkScan.Entry> entries =
                new ArrayList<ApkScan.Entry>();
        final List<ApkScan.Entry> allEntries =
                new ArrayList<ApkScan.Entry>();
        final ArrayAdapter<ApkScan.Entry> adapter =
                new ArrayAdapter<ApkScan.Entry>(this,
                        android.R.layout.simple_list_item_1, entries);
        list.setAdapter(adapter);
        final AlertDialog dialog = dialogBuilder()
                .setTitle("Pilih APK")
                .setView(box)
                .setNegativeButton("Batal", null)
                .setNeutralButton("Pindai ulang", null)
                .create();
        final Runnable load = new Runnable() {
            @Override
            public void run() {
                pathLabel.setText(
                        "Memindai APK di semua storage…");
                lanes.submitQueued(WorkLanes.Lane.SCAN, new Runnable() {
                    @Override
                    public void run() {
                        final List<ApkScan.Entry> found = scanApks();
                        mainHandler.post(new Runnable() {
                            @Override
                            public void run() {
                                allEntries.clear();
                                allEntries.addAll(found);
                                applyPickerFilter(search, allEntries,
                                        entries, adapter);
                                pathLabel.setText(found.isEmpty()
                                        ? "Tidak ada APK ditemukan di "
                                                + "semua storage"
                                        : "APK ditemukan: "
                                                + found.size()
                                                + " (terbaru dulu)");
                            }
                        });
                    }
                });
            }
        };
        list.setOnItemClickListener(
                new android.widget.AdapterView.OnItemClickListener() {
                    @Override
                    public void onItemClick(
                            android.widget.AdapterView<?> parent, View view,
                            int position, long id) {
                        dialog.dismiss();
                        onInternalPicked(entries.get(position).path);
                    }
                });
        search.addTextChangedListener(new android.text.TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int a,
                    int b, int c) {
            }

            @Override
            public void onTextChanged(CharSequence s, int a,
                    int b, int c) {
                applyPickerFilter(search, allEntries, entries, adapter);
            }

            @Override
            public void afterTextChanged(android.text.Editable s) {
            }
        });
        dialog.setOnShowListener(new DialogInterface.OnShowListener() {
            @Override
            public void onShow(DialogInterface d) {
                dialog.getButton(AlertDialog.BUTTON_NEUTRAL)
                        .setOnClickListener(new View.OnClickListener() {
                            @Override
                            public void onClick(View v) {
                                load.run();
                            }
                        });
            }
        });
        dialog.show();
        load.run();
    }

    private void applyPickerFilter(EditText search,
            List<ApkScan.Entry> all, List<ApkScan.Entry> shown,
            ArrayAdapter<ApkScan.Entry> adapter) {
        String q = search.getText().toString().trim().toLowerCase();
        shown.clear();
        for (ApkScan.Entry e : all) {
            if (q.length() == 0
                    || e.path.toLowerCase().contains(q)) {
                shown.add(e);
            }
        }
        adapter.notifyDataSetChanged();
    }

    private void onInternalPicked(String path) {
        inputUri = Uri.fromFile(new File(path));
        inputValid = false;
        inputIsOriginal = false;
        inputLabel.setText("APK: " + path);
        appendLog("APK dipilih (picker internal): " + path);
        validatePickedInput();
    }

    private void validatePickedInput() {
        final Uri uri = inputUri;
        final int seq = ++validationSeq;
        setStatus("Memeriksa APK… tombol lain tetap bisa dipakai.");
        lanes.submitQueued(WorkLanes.Lane.VALIDATE, new Runnable() {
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
                    final boolean original = isOriginalApk(v);
                    appendLogUi(original
                            ? "APK ini terbukti asli (belum terpatch)."
                            : "APK ini sudah terpatch / bukan asli persis; "
                                    + "tidak dipakai untuk kembalikan total.");
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            if (seq != validationSeq) {
                                return; // pilihan lebih baru sedang diperiksa
                            }
                            if (uri.equals(inputUri)) {
                                inputValid = true;
                                inputIsOriginal = original;
                            }
                            setStatus("APK valid. Pilih Patch Minimal, Minimal+Mabar, atau Patch Penuh.");
                            if (pendingResetPick) {
                                pendingResetPick = false;
                                if (original) {
                                    showResetConfirm();
                                } else {
                                    appendLog("Kembalikan total dibatalkan: "
                                            + "berkas itu bukan APK asli. "
                                            + "Pilih APK FF22LAN asli, lalu "
                                            + "tekan tombolnya lagi.");
                                    toastUi("Itu bukan APK asli");
                                }
                            }
                        }
                    });
                } catch (final Exception e) {
                    appendLogUi("APK tidak valid: " + messageOf(e));
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            if (seq != validationSeq) {
                                return;
                            }
                            pendingResetPick = false;
                            setStatus("APK tidak valid — lihat log.");
                            Toast.makeText(MainActivity.this,
                                    "APK tidak valid",
                                    Toast.LENGTH_LONG).show();
                        }
                    });
                }
            }
        });
    }

    private PatcherCore.InputSupplier inputSupplier(final Uri uri) {
        return new PatcherCore.InputSupplier() {
            @Override
            public InputStream open() throws IOException {
                if ("file".equals(uri.getScheme())) {
                    return openFileOrRoot(uri.getPath());
                }
                InputStream in = getContentResolver().openInputStream(uri);
                if (in == null) {
                    throw new IOException("Tidak bisa membuka APK sumber.");
                }
                return in;
            }
        };
    }

    private void startPatch(final int mode) {
        if (inputUri == null) {
            setStatus("Pilih APK dulu, baru pencet Patch.");
            toastUi("Pilih APK dulu");
            return;
        }
        if (!inputValid) {
            setStatus(lanes.isRunning(WorkLanes.Lane.VALIDATE)
                    ? "APK masih diperiksa. Tunggu sebentar, lalu "
                            + "pencet Patch lagi. Tombol lain tetap bisa."
                    : "APK belum valid — lihat log, atau pilih APK lain.");
            toastUi("APK belum valid");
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
        boolean accepted = lanes.submitExclusive(
                WorkLanes.Lane.PATCH, new Runnable() {
            @Override
            public void run() {
                try {
                    // Patch minimal/minimal+mabar tidak mengunduh server.
                    File serverPackage = mode != 0 ? null : ServerPackage.ensureCached(
                            new File(getFilesDir(), "server-cache"),
                            serverListener());
                    String where = runPatchWithFallback(
                            in, difficulty, treeUri, treeLabel, serverPackage, mode);
                    setStatusUi("Selesai (" + (mode == 2 ? "minimal+mabar"
                            : mode == 1 ? "minimal" : "penuh")
                            + "): " + where
                            + " — uninstall APK lama, lalu pasang hasil ini.");
                    toastUi("Patch selesai");
                } catch (final SecurityException e) {
                    appendLogUi("Patch gagal: izin ditolak Android (" + messageOf(e)
                            + "). Hasil lama tidak ditimpa. Coba lagi; bila tetap "
                            + "ditolak, hapus " + OUTPUT_NAME + " lama di "
                            + destination + " lalu patch ulang.");
                    setStatusUi("Patch gagal: izin ditolak — lihat log.");
                    toastUi("Patch gagal");
                } catch (final Exception e) {
                    appendLogUi("Patch gagal: " + messageOf(e));
                    appendLogUi("Hasil lama tidak ditimpa bila patch belum selesai; "
                            + "berkas sementara dibersihkan.");
                    setStatusUi("Patch gagal — lihat log.");
                    toastUi("Patch gagal");
                }
            }
        });
        if (!accepted) {
            setStatus("Patch/kembalikan total sedang berjalan. "
                    + "Tunggu selesai, lalu pencet lagi.");
            toastUi("Patch sedang berjalan");
            return;
        }
        setStatus(mode == 2
                ? "Mem-patch minimal+mabar… jangan tutup aplikasi."
                : mode == 1
                ? "Mem-patch minimal… jangan tutup aplikasi."
                : "Mem-patch penuh… jangan tutup aplikasi.");
        progressBar.setProgress(0);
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
            Uri treeUri, String treeLabel, File serverPackage, int mode)
            throws Exception {
        if (treeUri != null) {
            try {
                return runPatch(new SafTarget(treeUri, treeLabel), in, difficulty, serverPackage, mode);
            } catch (OutputUnavailable e) {
                throw new IOException("Folder pilihan \"" + treeLabel
                        + "\" tidak bisa dipakai: " + messageOf(e)
                        + " Hasil lama tidak ditimpa. Pilih folder lain atau "
                        + "tekan \"Download otomatis\", lalu patch lagi.", e);
            }
        }
        if (Build.VERSION.SDK_INT >= 29) {
            try {
                return runPatch(new MediaStoreTarget(), in, difficulty, serverPackage, mode);
            } catch (OutputUnavailable e) {
                appendLogUi("Folder Download/UniversalPatcher tidak bisa dipakai ("
                        + messageOf(e) + "). Otomatis memakai folder aplikasi.");
            }
        } else {
            appendLogUi("Android versi lama: hasil ditulis ke folder aplikasi.");
        }
        return runPatch(new FileTarget(), in, difficulty, serverPackage, mode);
    }

    /** Kegagalan menyiapkan output sebelum patch dimulai (boleh fallback). */
    private static final class OutputUnavailable extends Exception {
        OutputUnavailable(String message, Throwable cause) {
            super(message, cause);
        }
    }

    private String runPatch(OutputTarget target, Uri in, String difficulty,
            File serverPackage, int mode)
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
                    optionsWithDifficulty(difficulty, mode));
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

    // ------------------------------------------------------------------
    // Kembalikan total ke awal
    // ------------------------------------------------------------------

    /**
     * APK asli terbukti bila hash utuhnya persis APK asli yang dikenal,
     * atau tidak ada satu pun byte patch matchserver yang sudah terpasang
     * dan tidak ada aset patch (assets/ff22patch/) di dalamnya. APK hasil
     * patch selalu gagal dua-duanya, jadi tidak akan dipasang sebagai
     * "asli".
     */
    private static boolean isOriginalApk(PatcherCore.Validation v) {
        if (v == null || v.identity == null) {
            return false;
        }
        if (ORIGINAL_APK_SHA256.equals(v.identity.apkSha256)) {
            return true;
        }
        if (v.matchServerPatchesAlreadyApplied > 0) {
            return false;
        }
        for (String entry : v.identity.entries) {
            if (entry.startsWith("assets/ff22patch/")
                    || entry.startsWith("assets/ff22patch-minimal/")
                    || entry.startsWith("assets/ff22patch-minimal-gm/")) {
                return false;
            }
        }
        return true;
    }

    private void onResetClicked() {
        if (lanes.isRunning(WorkLanes.Lane.PATCH)
                || lanes.isRunning(WorkLanes.Lane.ROOT)) {
            setStatus("Patch/Mode Root sedang berjalan. "
                    + "Tunggu selesai, lalu pencet lagi.");
            toastUi("Sedang berjalan");
            return;
        }
        if (inputUri != null && !inputValid
                && lanes.isRunning(WorkLanes.Lane.VALIDATE)) {
            pendingResetPick = true;
            setStatus("Menunggu pemeriksaan APK selesai…");
            return;
        }
        if (inputUri == null || !inputValid || !inputIsOriginal) {
            // Patcher tidak menyimpan salinan APK asli (913 MB), jadi
            // berkas aslinya dipilih dulu; sesudah terbukti asli,
            // konfirmasi reset langsung tampil.
            pendingResetPick = true;
            appendLog("Kembalikan total: pilih APK FF22LAN ASLI dulu "
                    + "(bukan hasil patch).");
            toastUi("Pilih APK asli dulu");
            pickInputButton.performClick();
            return;
        }
        showResetConfirm();
    }

    private void showResetConfirm() {
        final Uri original = inputUri;
        dialogBuilder()
                .setTitle("Kembalikan total ke awal?")
                .setMessage("Semua jejak patch dihapus permanen:\n"
                        + "• APK hasil patch (Download/UniversalPatcher)\n"
                        + "• Cache server + cache patcher\n"
                        + "• Log FF22LAN\n"
                        + "• Game terpatch dicopot beserta profil/save, "
                        + "server, dan data patch-nya\n\n"
                        + "Sesudah itu APK asli \""
                        + displayName(original)
                        + "\" dipasang lagi. Berkas APK asli itu sendiri "
                        + "tidak dihapus. OBB akan disalin ulang dari APK "
                        + "asli saat game pertama dibuka.\n\n"
                        + "Profil/save hasil patch tidak bisa dikembalikan.")
                .setNegativeButton("Batal", null)
                .setPositiveButton("Ya, kembalikan total",
                        new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface dialog, int which) {
                                performReset(original);
                            }
                        })
                .show();
    }

    /**
     * Urutan: hapus milik patcher (hasil patch, cache server, cache,
     * log yang terjangkau, folder pilihan) -> coba root untuk mencopot
     * game + sisa eksternalnya -> bila game masih terpasang, dialog
     * copot sistem -> pasang APK asli. Setiap langkah dicatat apa
     * adanya; yang gagal tidak diklaim berhasil.
     */
    private void performReset(final Uri original) {
        final Uri treeUri = outputTreeUri;
        final String treeLabel = outputTreeLabel;
        // Kembalikan total menyentuh hasil patch dan game terpasang:
        // pegang jalur PATCH+ROOT sekaligus supaya tidak bentrok
        // patch maupun Mode Root. Tombol tetap tidak dikunci.
        boolean accepted = lanes.submitExclusive(
                WorkLanes.Lane.PATCH, WorkLanes.Lane.ROOT, new Runnable() {
            @Override
            public void run() {
                int deleted = 0;
                int failed = 0;

                // 1. Cache server unduhan + cache patcher.
                int[] r = deleteTree(new File(getFilesDir(), "server-cache"));
                deleted += r[0]; failed += r[1];
                appendLogUi("Cache server: " + r[0] + " berkas dihapus"
                        + (r[1] > 0 ? ", " + r[1] + " gagal" : "") + ".");
                r = deleteChildren(getCacheDir());
                deleted += r[0]; failed += r[1];
                appendLogUi("Cache patcher: " + r[0] + " berkas dihapus"
                        + (r[1] > 0 ? ", " + r[1] + " gagal" : "") + ".");

                // 2. Hasil patch di folder aplikasi (jalur cadangan).
                File fallbackBase = getExternalFilesDir(
                        Environment.DIRECTORY_DOWNLOADS);
                if (fallbackBase != null) {
                    r = deleteTree(new File(fallbackBase, "UniversalPatcher"));
                    deleted += r[0]; failed += r[1];
                    if (r[0] + r[1] > 0) {
                        appendLogUi("Hasil patch folder aplikasi: " + r[0]
                                + " dihapus"
                                + (r[1] > 0 ? ", " + r[1] + " gagal" : "")
                                + ".");
                    }
                }

                // 3. Hasil patch + log di Download lewat MediaStore.
                // Berkas milik patcher terhapus; log milik game bisa
                // ditolak scoped storage (dicatat, jalur root/manual).
                if (Build.VERSION.SDK_INT >= 29) {
                    r = deleteFromDownloads(
                            AtomicOutputCommitter.DEFAULT_RELATIVE_PATH, true);
                    deleted += r[0]; failed += r[1];
                    appendLogUi("Download/UniversalPatcher: " + r[0]
                            + " berkas hasil patch dihapus"
                            + (r[1] > 0 ? ", " + r[1] + " gagal" : "") + ".");
                    r = deleteFromDownloads(LOG_RELATIVE_PATH, false);
                    deleted += r[0]; failed += r[1];
                    appendLogUi("Download/FF22LAN (log): " + r[0] + " dihapus"
                            + (r[1] > 0
                                    ? ", " + r[1] + " tidak terjangkau "
                                            + "(milik game)"
                                    : "")
                            + ".");
                }

                // 4. Hasil patch di folder pilihan SAF, bila ada.
                if (treeUri != null) {
                    r = deleteFromSafFolder(treeUri, treeLabel);
                    deleted += r[0]; failed += r[1];
                    appendLogUi("Folder pilihan \"" + treeLabel + "\": " + r[0]
                            + " berkas hasil patch dihapus"
                            + (r[1] > 0 ? ", " + r[1] + " gagal" : "") + ".");
                }

                // 5. Preferensi patcher (folder pilihan dll) dibersihkan;
                // APK asli yang menunggu dipasang disimpan sesudahnya.
                getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                        .edit().clear().apply();

                // 6. Root (bila ada): copot game + profil/server/data
                // patch + sisa eksternal sekaligus. Gagal/ditolak bukan
                // akhir: jatuh ke dialog copot sistem di bawah.
                boolean gameGone = !isGameInstalled();
                if (!gameGone) {
                    appendLogUi("Mencoba root untuk mencopot game terpatch "
                            + "beserta profil/servernya…");
                    String rootResult = rootUninstallGame();
                    appendLogUi(rootResult);
                    gameGone = !isGameInstalled();
                } else {
                    // Game sudah tidak terpasang; sisa eksternal dicoba
                    // dibersihkan root juga, tanpa memaksa.
                    appendLogUi(rootCleanExternalLeftovers());
                }

                final boolean gone = gameGone;
                final int totalDeleted = deleted;
                final int totalFailed = failed;
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        outputTreeUri = null;
                        outputTreeLabel = null;
                        updateDestinationLabel();
                        appendLog("Pembersihan selesai: " + totalDeleted
                                + " berkas dihapus"
                                + (totalFailed > 0
                                        ? ", " + totalFailed
                                                + " tidak terjangkau/gagal"
                                        : "")
                                + ".");
                        if (gone) {
                            setStatus(
                                    "Game terpatch sudah hilang. Memasang "
                                            + "APK asli…");
                            launchInstallOriginal(original);
                        } else {
                            // Simpan APK asli yang menunggu, supaya
                            // sesudah copot selesai (atau patcher dibuka
                            // lagi) pemasangan lanjut sendiri.
                            pendingInstallOriginalUri = original;
                            installLaunchAttempted = false;
                            getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                                    .edit()
                                    .putString(PREF_PENDING_ORIGINAL_URI,
                                            original.toString())
                                    .apply();
                            setStatus("Konfirmasi copot game terpatch; "
                                    + "jangan centang simpan data.");
                            launchUninstallGame();
                        }
                    }
                });
            }
        });
        if (!accepted) {
            setStatus("Patch/kembalikan total sedang berjalan. "
                    + "Tunggu selesai, lalu pencet lagi.");
            toastUi("Sedang berjalan");
            return;
        }
        setStatus("Mengembalikan total ke awal…");
        progressBar.setProgress(0);
    }

    /** @return {terhapus, gagal} */
    private int[] deleteTree(File file) {
        int[] counts = new int[]{0, 0};
        if (file == null || !file.exists()) {
            return counts;
        }
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) {
                for (File child : children) {
                    int[] r = deleteTree(child);
                    counts[0] += r[0];
                    counts[1] += r[1];
                }
            }
        }
        if (file.delete()) {
            counts[0]++;
        } else if (file.exists()) {
            counts[1]++;
        }
        return counts;
    }

    /** Hapus isi folder, foldernya sendiri dipertahankan. */
    private int[] deleteChildren(File dir) {
        int[] counts = new int[]{0, 0};
        if (dir == null) {
            return counts;
        }
        File[] children = dir.listFiles();
        if (children == null) {
            return counts;
        }
        for (File child : children) {
            int[] r = deleteTree(child);
            counts[0] += r[0];
            counts[1] += r[1];
        }
        return counts;
    }

    /**
     * Hapus berkas di subfolder Download lewat MediaStore.
     * patchOutputOnly=true: hanya hasil patch/sementara/cadangan
     * (APK asli yang kebetulan disimpan di folder yang sama aman).
     * false: semua berkas log ff22-full* di folder itu.
     */
    private int[] deleteFromDownloads(String relativePath,
            boolean patchOutputOnly) {
        int[] counts = new int[]{0, 0};
        Uri collection = MediaStore.Downloads.getContentUri(
                MediaStore.VOLUME_EXTERNAL_PRIMARY);
        List<Uri> targets = new ArrayList<Uri>();
        Cursor cursor = null;
        try {
            cursor = getContentResolver().query(collection,
                    new String[]{MediaStore.MediaColumns._ID,
                            MediaStore.MediaColumns.DISPLAY_NAME,
                            MediaStore.MediaColumns.RELATIVE_PATH},
                    MediaStore.MediaColumns.RELATIVE_PATH + " LIKE ?",
                    new String[]{relativePath + "%"}, null);
            if (cursor == null) {
                return counts;
            }
            while (cursor.moveToNext()) {
                String relative = cursor.getString(2);
                String name = cursor.getString(1);
                if (relative == null || name == null) {
                    continue;
                }
                String normalized = relative.endsWith("/")
                        ? relative.substring(0, relative.length() - 1)
                        : relative;
                if (!relativePath.equals(normalized)) {
                    continue;
                }
                boolean match = patchOutputOnly
                        ? AtomicOutputCommitter.isLeftoverName(name)
                                || AtomicOutputCommitter.isOutputName(name)
                        : name.startsWith("ff22-full");
                if (match) {
                    targets.add(ContentUris.withAppendedId(
                            collection, cursor.getLong(0)));
                }
            }
        } catch (Exception e) {
            appendLogUi("Membaca " + relativePath + " gagal: "
                    + messageOf(e));
            counts[1]++;
            return counts;
        } finally {
            if (cursor != null) {
                cursor.close();
            }
        }
        for (Uri target : targets) {
            try {
                if (getContentResolver().delete(target, null, null) > 0) {
                    counts[0]++;
                } else {
                    counts[1]++;
                }
            } catch (Exception ignored) {
                counts[1]++;
            }
        }
        return counts;
    }

    private int[] deleteFromSafFolder(Uri treeUri, String treeLabel) {
        int[] counts = new int[]{0, 0};
        try {
            SafTarget target = new SafTarget(treeUri, treeLabel);
            for (Child child : target.listChildren()) {
                if (AtomicOutputCommitter.isLeftoverName(child.name)
                        || AtomicOutputCommitter.isOutputName(child.name)) {
                    if (deleteQuietly(target, child.uri)) {
                        counts[0]++;
                    } else {
                        counts[1]++;
                    }
                }
            }
        } catch (Exception e) {
            appendLogUi("Folder pilihan tidak terbaca: " + messageOf(e));
            counts[1]++;
        }
        return counts;
    }

    private boolean isGameInstalled() {
        try {
            getPackageManager().getPackageInfo(GAME_PACKAGE, 0);
            return true;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        } catch (Exception e) {
            // Visibilitas paket ditolak: anggap masih ada, dialog copot
            // sistem yang menentukan.
            return true;
        }
    }

    /**
     * Jalur root: satu perintah tetap (tanpa masukan pengguna) mencopot
     * game beserta data internalnya (profil lan-profile.json, server
     * ff22server, save) dan sisa eksternal (log, OBB, hasil patch).
     * APK asli pengguna tidak disentuh: yang dihapus di
     * Download/UniversalPatcher hanya nama hasil patch/sementara/
     * cadangan.
     */
    private String rootUninstallGame() {
        String script = "am force-stop " + GAME_PACKAGE + "; "
                + "pm uninstall " + GAME_PACKAGE + "; "
                + "rm -rf /data/user/0/" + GAME_PACKAGE
                + " /storage/emulated/0/Android/data/" + GAME_PACKAGE
                + " /storage/emulated/0/Android/obb/" + GAME_PACKAGE
                + " /storage/emulated/0/Download/FF22LAN; "
                + "rm -f /storage/emulated/0/Download/UniversalPatcher/"
                + OUTPUT_NAME
                + " /storage/emulated/0/Download/UniversalPatcher/"
                + TEMP_NAME
                + " /storage/emulated/0/Download/UniversalPatcher/"
                + BACKUP_NAME;
        String out = runSu(script);
        if (out == null) {
            return "Root tidak tersedia/ditolak; lanjut dialog copot sistem.";
        }
        return isGameInstalled()
                ? "Root jalan tetapi game masih terpasang (" + out
                        + "); lanjut dialog copot sistem."
                : "Root berhasil: game terpatch, profil, server, log, dan "
                        + "OBB patch terhapus (" + out + ").";
    }

    private String rootCleanExternalLeftovers() {
        String script = "rm -rf /data/user/0/" + GAME_PACKAGE
                + " /storage/emulated/0/Android/data/" + GAME_PACKAGE
                + " /storage/emulated/0/Android/obb/" + GAME_PACKAGE
                + " /storage/emulated/0/Download/FF22LAN; "
                + "rm -f /storage/emulated/0/Download/UniversalPatcher/"
                + OUTPUT_NAME
                + " /storage/emulated/0/Download/UniversalPatcher/"
                + TEMP_NAME
                + " /storage/emulated/0/Download/UniversalPatcher/"
                + BACKUP_NAME;
        String out = runSu(script);
        return out == null
                ? "Game sudah tidak terpasang. Sisa eksternal (log/OBB) "
                        + "tidak bisa dibersihkan tanpa root; hapus manual "
                        + "Download/FF22LAN bila masih ada."
                : "Game sudah tidak terpasang; sisa eksternal dibersihkan "
                        + "lewat root.";
    }

    /** @return keluaran su yang diringkas, atau null bila gagal/timeout */
    private String runSu(String script) {
        Process process = null;
        try {
            process = new ProcessBuilder("su", "-c", script)
                    .redirectErrorStream(true)
                    .start();
            final Process running = process;
            final StringBuilder out = new StringBuilder();
            Thread reader = new Thread(new Runnable() {
                @Override
                public void run() {
                    try {
                        BufferedReader br = new BufferedReader(
                                new InputStreamReader(running.getInputStream()));
                        String line;
                        while ((line = br.readLine()) != null) {
                            synchronized (out) {
                                if (out.length() < 512) {
                                    out.append(line).append(' ');
                                }
                            }
                        }
                    } catch (IOException ignored) {
                        // Proses dimatikan timeout; keluaran seadanya.
                    }
                }
            }, "reset-su");
            reader.setDaemon(true);
            reader.start();
            // Beri waktu pengguna menyetujui prompt root.
            if (!process.waitFor(45, TimeUnit.SECONDS)) {
                process.destroyForcibly();
                return null;
            }
            reader.join(2000);
            if (process.exitValue() != 0) {
                return null;
            }
            String text;
            synchronized (out) {
                text = out.toString().trim();
            }
            return text.length() == 0 ? "ok" : text;
        } catch (Exception e) {
            if (process != null) {
                process.destroyForcibly();
            }
            return null;
        }
    }

    // --- Mode Root v2.38: overlay langsung ke folder game ---

    private static final String GAME_FILES_DIR =
            "/data/user/0/" + GAME_PACKAGE + "/files";

    private void confirmRootApply() {
        if (lanes.isRunning(WorkLanes.Lane.ROOT)) {
            setStatus("Mode Root sedang bekerja. Tunggu selesai, "
                    + "lalu pencet lagi.");
            toastUi("Mode Root sedang bekerja");
            return;
        }
        dialogBuilder()
                .setTitle("Terapkan overlay via Root?")
                .setMessage("Game akan dimatikan, lalu " + RootOverlay.DEST_FILES.length + " berkas overlay "
                        + "Minimal+Mabar dipasang langsung ke folder server "
                        + "game. Berkas asli dibackup dan hash-nya "
                        + "diverifikasi. Profil dan state tidak disentuh, "
                        + "APK game tidak diubah. Catatan: spectate killer "
                        + "ada di patch byte APK (Patch Minimal+Mabar v2.37+), "
                        + "mode Root hanya overlay server; APK game lama "
                        + "bisa menimpa sebagian overlay saat start.")
                .setNegativeButton("Batal", null)
                .setPositiveButton("Terapkan",
                        new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface d, int w) {
                                startRootApply();
                            }
                        })
                .show();
    }

    private void confirmRootRollback() {
        if (lanes.isRunning(WorkLanes.Lane.ROOT)) {
            setStatus("Mode Root sedang bekerja. Tunggu selesai, "
                    + "lalu pencet lagi.");
            toastUi("Mode Root sedang bekerja");
            return;
        }
        dialogBuilder()
                .setTitle("Rollback Root?")
                .setMessage("Game akan dimatikan, lalu berkas server "
                        + "dikembalikan dari backup root terakhir persis "
                        + "seperti semula. Profil dan state tidak "
                        + "disentuh.")
                .setNegativeButton("Batal", null)
                .setPositiveButton("Rollback",
                        new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface d, int w) {
                                startRootRollback();
                            }
                        })
                .show();
    }

    private void startRootApply() {
        boolean accepted = lanes.submitExclusive(
                WorkLanes.Lane.ROOT, new Runnable() {
            @Override
            public void run() {
                String result;
                try {
                    result = rootApply();
                } catch (Exception e) {
                    result = "Mode Root gagal: " + messageOf(e);
                }
                appendLogUi(result);
                setStatusUi(result.startsWith("Mode Root berhasil")
                        ? "Overlay root terpasang terverifikasi."
                        : "Mode Root belum terpasang. Lihat log.");
            }
        });
        if (!accepted) {
            setStatus("Mode Root sedang bekerja. Tunggu selesai, "
                    + "lalu pencet lagi.");
            toastUi("Mode Root sedang bekerja");
            return;
        }
        setStatus("Mode Root: menyiapkan overlay...");
    }

    private void startRootRollback() {
        boolean accepted = lanes.submitExclusive(
                WorkLanes.Lane.ROOT, new Runnable() {
            @Override
            public void run() {
                String result;
                try {
                    String out = runSuFull(
                            RootOverlay.buildRollbackScript(GAME_FILES_DIR));
                    result = out != null && out.contains("ROOT_OK")
                            ? "Rollback Root berhasil: " + out.trim()
                            : "Rollback Root gagal: "
                                    + (out == null ? "root ditolak/timeout"
                                            : out.trim());
                } catch (Exception e) {
                    result = "Rollback Root gagal: " + messageOf(e);
                }
                appendLogUi(result);
                setStatusUi(result.startsWith("Rollback Root berhasil")
                        ? "Berkas server pulih dari backup."
                        : "Rollback Root belum berhasil. Lihat log.");
            }
        });
        if (!accepted) {
            setStatus("Mode Root sedang bekerja. Tunggu selesai, "
                    + "lalu pencet lagi.");
            toastUi("Mode Root sedang bekerja");
            return;
        }
        setStatus("Rollback Root: memulihkan backup...");
    }

    private String rootApply() throws Exception {
        if (!isGameInstalled()) {
            return "Mode Root gagal: game belum terpasang. Pasang hasil "
                    + "Patch Minimal+Mabar dulu, buka sekali sampai lobby, "
                    + "lalu pakai mode Root.";
        }
        // Stage overlay dari aset patcher ini; root yang menyalinnya
        // ke folder game. Hash dihitung dari byte yang sama.
        File stageDir = new File(getFilesDir(), "root-overlay-stage");
        List<String> hashes = new ArrayList<String>();
        List<Long> sizes = new ArrayList<Long>();
        for (int i = 0; i < RootOverlay.DEST_FILES.length; i++) {
            byte[] data = readAssetBytes(RootOverlay.ASSET_FILES[i]);
            File dest = new File(stageDir, RootOverlay.DEST_FILES[i]);
            File parent = dest.getParentFile();
            if (parent != null && !parent.exists()) {
                parent.mkdirs();
            }
            java.io.FileOutputStream out =
                    new java.io.FileOutputStream(dest);
            try {
                out.write(data);
                out.getFD().sync();
            } finally {
                out.close();
            }
            hashes.add(RootOverlay.sha256Hex(data));
            sizes.add((long) data.length);
        }
        String check = runSuFull(
                RootOverlay.buildCheckScript(GAME_FILES_DIR));
        if (check == null || !check.contains("ROOT=1")) {
            return "Mode Root gagal: root tidak tersedia/ditolak"
                    + (check == null ? "." : " (" + check.trim() + ").");
        }
        appendLogUi("Cek root: " + check.trim());
        if (!check.contains("TREE=1")) {
            return "Mode Root gagal: folder ff22server game tidak "
                    + "terlihat root di semua lokasi yang dicari. "
                    + "Diag: " + check.trim();
        }
        if (!check.contains("LOGIN_FIX=1")) {
            return "Mode Root gagal: APK game terpasang belum hasil "
                    + "Patch Minimal+Mabar, jadi overlay belum ada. Patch "
                    + "APK dulu sekali; sesudah itu mode Root bisa "
                    + "dipakai tanpa patch ulang.";
        }
        String stamp = new java.text.SimpleDateFormat(
                "yyyyMMdd-HHmmss", java.util.Locale.US)
                .format(new java.util.Date());
        String backupDir = GAME_FILES_DIR + "/ff22server/root-backup-"
                + stamp;
        String out = runSuFull(RootOverlay.buildApplyScript(
                GAME_FILES_DIR, stageDir.getAbsolutePath(), backupDir,
                hashes, sizes));
        if (out == null || !out.contains("ROOT_OK")) {
            return "Mode Root gagal: "
                    + (out == null ? "root ditolak/timeout" : out.trim());
        }
        return "Mode Root berhasil: overlay Minimal+Mabar terpasang "
                + "terverifikasi hash, backup di " + backupDir
                + ". Profil/state tidak disentuh. Buka game seperti "
                + "biasa. (" + out.trim() + ")";
    }


    // --- Ganti ID akun v2.51: database lokal + social konsisten ---

    private void confirmIdChange() {
        if (lanes.isRunning(WorkLanes.Lane.ROOT)) {
            setStatus("Mode Root sedang bekerja. Tunggu selesai, "
                    + "lalu pencet lagi.");
            toastUi("Mode Root sedang bekerja");
            return;
        }
        final long newUid = AccountIdChange.parseNewUid(
                idInput.getText().toString());
        if (newUid < 0) {
            appendLogUi("Ganti ID gagal: ID harus 8-9 digit angka, "
                    + "mis. 12345678.");
            setStatus("ID tidak valid. Isi 8-9 digit angka.");
            return;
        }
        dialogBuilder()
                .setTitle("Ganti ID akun jadi " + newUid + "?")
                .setMessage("Game akan dimatikan, lalu ID tampil "
                        + "diganti jadi " + newUid + " di database "
                        + "lokal dan identitas social sekaligus. "
                        + "Profil permanen tidak disentuh, jadi game "
                        + "tetap jalan dan APK ori tetap menerima "
                        + "profil yang sama. Profil, database, dan "
                        + "identitas dibackup dulu; gagal di tengah "
                        + "otomatis dipulihkan dari backup.")
                .setNegativeButton("Batal", null)
                .setPositiveButton("Ganti ID",
                        new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface d, int w) {
                                startIdChange(newUid);
                            }
                        })
                .show();
    }

    private void startIdChange(final long newUid) {
        boolean accepted = lanes.submitExclusive(
                WorkLanes.Lane.ROOT, new Runnable() {
            @Override
            public void run() {
                String result;
                try {
                    result = idChange(newUid);
                } catch (Exception e) {
                    result = "Ganti ID gagal: " + messageOf(e);
                }
                appendLogUi(result);
                setStatusUi(result.startsWith("Ganti ID berhasil")
                        ? "ID akun sudah diganti terverifikasi."
                        : "Ganti ID belum berhasil. Lihat log.");
            }
        });
        if (!accepted) {
            setStatus("Mode Root sedang bekerja. Tunggu selesai, "
                    + "lalu pencet lagi.");
            toastUi("Mode Root sedang bekerja");
            return;
        }
        setStatus("Ganti ID: menyiapkan backup...");
    }

    private String idChange(long newUid) throws Exception {
        if (!isGameInstalled()) {
            return "Ganti ID gagal: game belum terpasang. Pasang "
                    + "game, buka sekali sampai lobby, lalu ulangi.";
        }
        File stageDir = new File(getFilesDir(), "id-change-stage");
        String stamp = new java.text.SimpleDateFormat(
                "yyyyMMdd-HHmmss", java.util.Locale.US)
                .format(new java.util.Date());
        String backupDir = GAME_FILES_DIR
                + "/ff22server/root-backup-id-" + stamp;
        String prep = runSuFull(AccountIdChange.buildPrepareScript(
                GAME_FILES_DIR, stageDir.getAbsolutePath(), backupDir,
                android.os.Process.myUid()));
        if (prep == null || !prep.contains("ID_PREPARED")) {
            return "Ganti ID gagal: "
                    + (prep == null ? "root ditolak/timeout"
                            : prep.trim());
        }
        appendLogUi("Backup ID: " + backupDir);
        long oldUid = editStagedAccountId(stageDir, newUid);
        if (oldUid == newUid) {
            return "Ganti ID berhasil: ID akun sudah " + newUid
                    + ", tidak ada yang diubah. Backup di "
                    + backupDir + ".";
        }
        String out = runSuFull(AccountIdChange.buildInstallScript(
                GAME_FILES_DIR, stageDir.getAbsolutePath(), backupDir));
        if (out == null || !out.contains("ID_OK")) {
            return "Ganti ID gagal: "
                    + (out == null ? "root ditolak/timeout"
                            : out.trim())
                    + " Backup aman di " + backupDir + ".";
        }
        return "Ganti ID berhasil: " + oldUid + " -> " + newUid
                + " di database + social, profil permanen utuh. "
                + "Backup di " + backupDir
                + ". Buka game seperti biasa; ID tampil " + newUid
                + ". (" + out.trim() + ")";
    }

    /**
     * Edit salinan stage: accounts.account_id, lan_profiles.local_uid,
     * match_results, state JSON (uid/account_id + referensi teman di
     * akun lain), dan kunci identitas social (token dibuang supaya
     * auth ulang memicu migrasi UID di server social). Profil
     * permanen hanya dibaca, tidak ditulis. Hasil dibaca balik dan
     * diverifikasi sebelum dikembalikan. @return ID lama.
     */
    private long editStagedAccountId(File stageDir, long newUid)
            throws Exception {
        File profileFile = new File(stageDir, "lan-profile.json");
        JSONObject profile = new JSONObject(
                new String(readFileBytes(profileFile), "UTF-8"));
        String profileId = profile.getString("profileId");
        long permanentUid = profile.getLong("uid");
        File dbFile = new File(stageDir, "lan.db");
        SQLiteDatabase db = SQLiteDatabase.openDatabase(
                dbFile.getAbsolutePath(), null,
                SQLiteDatabase.OPEN_READWRITE);
        try {
            long oldUid = -1;
            Cursor c = db.rawQuery(
                    "SELECT local_uid FROM lan_profiles"
                            + " WHERE profile_id = ?",
                    new String[]{profileId});
            try {
                if (c.moveToFirst()) {
                    oldUid = c.getLong(0);
                }
            } finally {
                c.close();
            }
            if (oldUid < 0) {
                // Belum pernah admit LAN: akun lokal = uid permanen.
                oldUid = permanentUid;
            }
            if (!accountExists(db, oldUid)) {
                throw new IOException("akun ID " + oldUid
                        + " tidak ada di database; buka game sampai "
                        + "lobby dulu lalu ulangi");
            }
            if (oldUid == newUid) {
                return oldUid;
            }
            if (accountExists(db, newUid)) {
                throw new IOException("ID " + newUid
                        + " sudah dipakai akun lain di database; "
                        + "tidak ada yang diubah");
            }
            db.beginTransaction();
            try {
                db.execSQL("UPDATE accounts SET account_id = ?"
                        + " WHERE account_id = ?",
                        new Object[]{newUid, oldUid});
                db.execSQL("UPDATE match_results SET account_id = ?"
                        + " WHERE account_id = ?",
                        new Object[]{newUid, oldUid});
                if (tableExists(db, "lan_profiles")) {
                    db.execSQL("UPDATE lan_profiles SET local_uid = ?"
                            + " WHERE local_uid = ?",
                            new Object[]{newUid, oldUid});
                }
                rewriteAccountStates(db, oldUid, newUid);
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
            // Baca balik: ID baru ada, ID lama hilang, profil cocok.
            if (!accountExists(db, newUid)
                    || accountExists(db, oldUid)) {
                throw new IOException("verifikasi database gagal "
                        + "sesudah edit; tidak dipasang");
            }
            Cursor v = db.rawQuery(
                    "SELECT local_uid FROM lan_profiles"
                            + " WHERE profile_id = ?",
                    new String[]{profileId});
            try {
                if (v.moveToFirst() && v.getLong(0) != newUid) {
                    throw new IOException("verifikasi lan_profiles "
                            + "gagal; tidak dipasang");
                }
            } finally {
                v.close();
            }
            // Checkpoint: berkas stage harus utuh tanpa WAL/SHM.
            db.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null).close();
            db.rawQuery("PRAGMA journal_mode=DELETE", null).close();
            rekeySocialIdentity(stageDir, oldUid, newUid);
            return oldUid;
        } finally {
            db.close();
        }
    }

    private boolean accountExists(SQLiteDatabase db, long uid) {
        Cursor c = db.rawQuery(
                "SELECT 1 FROM accounts WHERE account_id = ?",
                new String[]{String.valueOf(uid)});
        try {
            return c.moveToFirst();
        } finally {
            c.close();
        }
    }

    private boolean tableExists(SQLiteDatabase db, String name) {
        Cursor c = db.rawQuery(
                "SELECT 1 FROM sqlite_master WHERE type='table'"
                        + " AND name = ?",
                new String[]{name});
        try {
            return c.moveToFirst();
        } finally {
            c.close();
        }
    }

    /** State JSON semua akun: uid sendiri + referensi teman lama. */
    private void rewriteAccountStates(SQLiteDatabase db, long oldUid,
            long newUid) throws Exception {
        Cursor c = db.rawQuery(
                "SELECT account_id, state FROM accounts"
                        + " WHERE state IS NOT NULL", null);
        try {
            while (c.moveToNext()) {
                long accountId = c.getLong(0);
                String stateText = c.getString(1);
                if (stateText == null || stateText.length() == 0) {
                    continue;
                }
                JSONObject state = new JSONObject(stateText);
                boolean changed = false;
                if (accountId == newUid) {
                    state.put("uid", newUid);
                    state.put("account_id", newUid);
                    changed = true;
                }
                for (String key : new String[]{"friends",
                        "friend_ids", "requests", "virtual_friends"}) {
                    if (state.has(key) && replaceUidRefs(
                            state.get(key), oldUid, newUid)) {
                        changed = true;
                    }
                }
                if (changed) {
                    db.execSQL("UPDATE accounts SET state = ?"
                            + " WHERE account_id = ?",
                            new Object[]{state.toString(), accountId});
                }
            }
        } finally {
            c.close();
        }
    }

    private boolean replaceUidRefs(Object value, long oldUid,
            long newUid) throws Exception {
        boolean changed = false;
        if (value instanceof JSONArray) {
            JSONArray arr = (JSONArray) value;
            for (int i = 0; i < arr.length(); i++) {
                Object item = arr.get(i);
                if (item instanceof Number
                        && ((Number) item).longValue() == oldUid) {
                    arr.put(i, newUid);
                    changed = true;
                } else if (replaceUidRefs(item, oldUid, newUid)) {
                    changed = true;
                }
            }
        } else if (value instanceof JSONObject) {
            JSONObject obj = (JSONObject) value;
            java.util.Iterator<String> keys = obj.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                Object item = obj.get(key);
                if (("uid".equals(key) || "account_id".equals(key)
                        || "friend_uid".equals(key)
                        || "from_uid".equals(key)
                        || "to_uid".equals(key))
                        && item instanceof Number
                        && ((Number) item).longValue() == oldUid) {
                    obj.put(key, newUid);
                    changed = true;
                } else if (replaceUidRefs(item, oldUid, newUid)) {
                    changed = true;
                }
            }
        }
        return changed;
    }

    private void rekeySocialIdentity(File stageDir, long oldUid,
            long newUid) throws Exception {
        File file = new File(stageDir, "social-cloud-identity.json");
        if (!file.exists()) {
            return;
        }
        JSONObject store = new JSONObject(
                new String(readFileBytes(file), "UTF-8"));
        JSONObject accounts = store.optJSONObject("accounts");
        if (accounts == null) {
            return;
        }
        String oldKey = String.valueOf(oldUid);
        String newKey = String.valueOf(newUid);
        if (!accounts.has(oldKey)) {
            return;
        }
        if (accounts.has(newKey)) {
            throw new IOException("identitas social ID " + newUid
                    + " sudah ada; tidak ada yang dipasang");
        }
        JSONObject identity = accounts.getJSONObject(oldKey);
        // Token lama terikat ID lama di server social: buang supaya
        // auth ulang dengan ID baru memicu migrasi profil social.
        identity.remove("token");
        identity.remove("token_expires_at");
        accounts.put(newKey, identity);
        accounts.remove(oldKey);
        java.io.FileOutputStream out =
                new java.io.FileOutputStream(file);
        try {
            out.write(store.toString().getBytes("UTF-8"));
            out.getFD().sync();
        } finally {
            out.close();
        }
    }

    private byte[] readFileBytes(File file) throws IOException {
        FileInputStream in = new FileInputStream(file);
        try {
            java.io.ByteArrayOutputStream out =
                    new java.io.ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int n;
            while ((n = in.read(buffer)) >= 0) {
                out.write(buffer, 0, n);
            }
            return out.toByteArray();
        } finally {
            in.close();
        }
    }

    private byte[] readAssetBytes(String name) throws IOException {
        InputStream in = getAssets().open(name);
        try {
            java.io.ByteArrayOutputStream out =
                    new java.io.ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int n;
            while ((n = in.read(buffer)) >= 0) {
                out.write(buffer, 0, n);
            }
            return out.toByteArray();
        } finally {
            in.close();
        }
    }

    // Varian su yang terbukti melihat pohon game di sesi ini.
    // su biasa mewarisi mount namespace patcher: data aplikasi lain
    // (ff22server game) bisa tidak terlihat walau path-nya ada dan
    // game sudah lobby (Kas 19 Des 21.13, TREE=0). Jalur bypass:
    // mount-master Magisk, lalu nsenter ke namespace init.
    private int rootSuVariant = -1;

    private String[][] rootSuCommands(String script) {
        return new String[][]{
                {"su", "-c", script},
                {"su", "--mount-master", "-c", script},
                {"su", "-M", "-c", script},
                // Skrip lewat stdin: tanpa masalah quoting nsenter.
                {"su", "-c", "nsenter -t 1 -m sh"},
                {"su", "0", "sh", "-c", script},
        };
    }

    /**
     * Seperti runSu, tetapi keluaran penuh dikembalikan apa pun kode
     * keluarnya (penanda ROOT_OK/ROOT_FAIL yang menentukan), supaya
     * kegagalan mode root tidak diam-diam. Bila varian su tidak
     * melihat pohon game (TREE=0 / pohon belum ada / backup belum
     * ada, semua gagal sebelum menulis apa pun), varian berikutnya
     * dicoba; kegagalan lain tidak diulang.
     */
    private String runSuFull(String script) {
        return runSuFull(script, 8192);
    }

    private String runSuFull(String script, final int outCap) {
        String[][] cmds = rootSuCommands(script);
        int[] order = new int[cmds.length];
        int n = 0;
        if (rootSuVariant >= 0 && rootSuVariant < cmds.length) {
            order[n++] = rootSuVariant;
        }
        for (int i = 0; i < cmds.length; i++) {
            if (i != rootSuVariant) {
                order[n++] = i;
            }
        }
        String last = null;
        for (int k = 0; k < order.length; k++) {
            int v = order[k];
            String out = runSuVariant(cmds[v], v == 3 ? script : null,
                    outCap);
            if (out != null && (out.contains("TREE=1")
                    || out.contains("ROOT_OK"))) {
                rootSuVariant = v;
                return out;
            }
            boolean retryable = out == null || out.trim().length() == 0
                    || out.contains("TREE=0")
                    || out.contains("pohon server belum ada")
                    || out.contains("belum ada backup root")
                    || out.contains("SCAN_FAIL");
            if (!retryable) {
                return out;
            }
            if (out != null && out.trim().length() > 0) {
                last = out;
            }
        }
        return last;
    }

    private String runSuVariant(String[] cmd, String stdinScript,
            final int outCap) {
        Process process = null;
        try {
            process = new ProcessBuilder(cmd)
                    .redirectErrorStream(true)
                    .start();
            if (stdinScript != null) {
                java.io.OutputStream os = process.getOutputStream();
                os.write(stdinScript.getBytes("UTF-8"));
                os.flush();
                os.close();
            }
            final Process running = process;
            final StringBuilder out = new StringBuilder();
            Thread reader = new Thread(new Runnable() {
                @Override
                public void run() {
                    try {
                        BufferedReader br = new BufferedReader(
                                new InputStreamReader(
                                        running.getInputStream()));
                        String line;
                        while ((line = br.readLine()) != null) {
                            synchronized (out) {
                                if (out.length() < outCap) {
                                    out.append(line).append('\n');
                                }
                            }
                        }
                    } catch (IOException ignored) {
                        // Proses dimatikan timeout; keluaran seadanya.
                    }
                }
            }, "root-overlay-su");
            reader.setDaemon(true);
            reader.start();
            if (!process.waitFor(45, TimeUnit.SECONDS)) {
                process.destroyForcibly();
                return null;
            }
            reader.join(2000);
            synchronized (out) {
                return out.toString();
            }
        } catch (Exception e) {
            if (process != null) {
                process.destroyForcibly();
            }
            return null;
        }
    }

    private void launchUninstallGame() {
        Intent intent = new Intent(Intent.ACTION_DELETE,
                Uri.parse("package:" + GAME_PACKAGE));
        try {
            startActivityForResult(intent, REQ_UNINSTALL_GAME);
            appendLog("Dialog copot game terpatch dibuka. Konfirmasi "
                    + "copot, JANGAN centang simpan data, supaya profil/"
                    + "server patch ikut hilang. Sesudahnya APK asli "
                    + "langsung dipasang.");
        } catch (ActivityNotFoundException e) {
            appendLog("Dialog copot tidak tersedia. Copot FF22LAN manual "
                    + "di Pengaturan > Aplikasi (tanpa simpan data), lalu "
                    + "buka patcher ini lagi: APK asli yang menunggu "
                    + "langsung dipasang.");
            toastUi("Copot game manual dulu");
        }
    }

    private void onUninstallReturned() {
        if (!isGameInstalled()) {
            Uri original = pendingInstallOriginalUri;
            if (original != null) {
                launchInstallOriginal(original);
            }
        } else {
            appendLog("Game terpatch masih terpasang (copot dibatalkan). "
                    + "Kembalikan total belum selesai: tekan tombolnya "
                    + "lagi, atau copot manual lalu buka patcher ini.");
            toastUi("Game masih terpasang");
        }
    }

    private void launchInstallOriginal(Uri original) {
        installLaunchAttempted = true;
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(original, APK_MIME);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        intent.setClipData(ClipData.newUri(
                getContentResolver(), displayName(original), original));
        try {
            startActivity(intent);
            appendLog("Memasang APK asli " + displayName(original)
                    + ". Konfirmasi Pasang di layar sistem; bila Android "
                    + "meminta izin pasang dari patcher ini, izinkan.");
            statusLabel.setText("Memasang APK asli… konfirmasi di layar "
                    + "sistem.");
            clearPendingInstall();
        } catch (ActivityNotFoundException e) {
            installLaunchAttempted = false;
            appendLog("Pemasang APK tidak tersedia. Pasang manual berkas "
                    + "asli " + displayName(original) + " lewat pengelola "
                    + "berkas.");
            toastUi("Pasang APK asli manual");
        }
    }

    private void restorePendingInstall() {
        String saved = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                .getString(PREF_PENDING_ORIGINAL_URI, null);
        if (saved != null) {
            pendingInstallOriginalUri = Uri.parse(saved);
            appendLog("Kembalikan total belum selesai: APK asli menunggu "
                    + "dipasang sesudah game terpatch dicopot.");
        }
    }

    private void clearPendingInstall() {
        pendingInstallOriginalUri = null;
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit()
                .remove(PREF_PENDING_ORIGINAL_URI).apply();
    }

    private String selectedDifficulty() {
        int checked = difficultyGroup.getCheckedRadioButtonId();
        int index = checked - 100;
        if (index < 0 || index >= PatcherCore.TRAINING_DIFFICULTIES.length) {
            return PatcherCore.DEFAULT_TRAINING_DIFFICULTY;
        }
        return PatcherCore.TRAINING_DIFFICULTIES[index];
    }

    private static PatcherCore.PatchOptions optionsWithDifficulty(
            String difficulty, int mode) {
        PatcherCore.PatchOptions options = new PatcherCore.PatchOptions();
        options.trainingDifficulty = difficulty;
        options.minimal = mode == 1;
        options.minimalGm = mode == 2;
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
        public InputStream openMinimalClasses3Dex() throws IOException {
            return assets.open("patch/classes3-minimal.dex");
        }

        @Override
        public InputStream openMabarClasses3Dex() throws IOException {
            return assets.open("patch/classes3-mabar.dex");
        }

        @Override
        public InputStream openMinimalGmClasses3Dex() throws IOException {
            return assets.open("patch/classes3-minimal-gm.dex");
        }

        @Override
        public List<String> listMinimalGmOverlay() throws IOException {
            List<String> out = new ArrayList<String>();
            collect("patch/ff22patch-minimal-gm", "", out);
            Collections.sort(out);
            return out;
        }

        @Override
        public InputStream openMinimalGmOverlay(String relativeName)
                throws IOException {
            return assets.open("patch/ff22patch-minimal-gm/" + relativeName);
        }

        @Override
        public InputStream openKeystore() throws IOException {
            return assets.open("patch/keystore.p12");
        }
    }

    // ------------------------------------------------------------------
    // Utilitas UI
    // ------------------------------------------------------------------

    // ------------------------------------------------------------------
    // Gaya UI (antislop): satu aksen, hierarki dari ukuran/berat,
    // target sentuh >= 48dp, teks tombol boleh membungkus.
    // ------------------------------------------------------------------

    /** Padding samping: kolom dibatasi ~560dp di layar lebar/tablet. */
    private void applyContentPadding() {
        int widthDp = getResources().getConfiguration().screenWidthDp;
        int sideDp = widthDp > 600
                ? Math.max(20, (widthDp - 560) / 2) : 20;
        rootLayout.setPadding(dp(sideDp), dp(24), dp(sideDp), dp(36));
    }

    @Override
    public void onConfigurationChanged(
            android.content.res.Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (THEME_SYSTEM.equals(themeMode)) {
            darkMode = isSystemDark(newConfig);
        }
        if (rootLayout != null) {
            applyContentPadding();
            applyTheme();
        }
    }


    private void loadThemeMode() {
        themeMode = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                .getString(PREF_THEME_MODE, THEME_SYSTEM);
        if (!THEME_DARK.equals(themeMode)
                && !THEME_LIGHT.equals(themeMode)) {
            themeMode = THEME_SYSTEM;
        }
        darkMode = THEME_DARK.equals(themeMode)
                || (THEME_SYSTEM.equals(themeMode)
                && isSystemDark(getResources().getConfiguration()));
    }

    private boolean isSystemDark(
            android.content.res.Configuration config) {
        return (config.uiMode
                & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
                == android.content.res.Configuration.UI_MODE_NIGHT_YES;
    }

    private void cycleThemeMode() {
        if (THEME_SYSTEM.equals(themeMode)) {
            themeMode = THEME_DARK;
        } else if (THEME_DARK.equals(themeMode)) {
            themeMode = THEME_LIGHT;
        } else {
            themeMode = THEME_SYSTEM;
        }
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit()
                .putString(PREF_THEME_MODE, themeMode).apply();
        darkMode = THEME_DARK.equals(themeMode)
                || (THEME_SYSTEM.equals(themeMode)
                && isSystemDark(getResources().getConfiguration()));
        applyTheme();
    }

    private AlertDialog.Builder dialogBuilder() {
        return new AlertDialog.Builder(this, darkMode
                ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert);
    }

    private int colorBackground() {
        return darkMode ? 0xFF0B1020 : 0xFFFFFFFF;
    }

    private int colorSurface() {
        return darkMode ? 0xFF151D2E : 0xFFFFFFFF;
    }

    private int colorSurfacePressed() {
        return darkMode ? 0xFF1E2A42 : 0xFFE8ECF2;
    }

    private int colorBorder() {
        return darkMode ? 0xFF2B3852 : 0xFFD9DEE6;
    }

    private int colorTextPrimary() {
        return darkMode ? 0xFFF3F6FC : 0xFF111827;
    }

    private int colorTextSecondary() {
        return darkMode ? 0xFFC3CCDC : 0xFF374151;
    }

    private int colorTextMuted() {
        return darkMode ? 0xFF94A3B8 : 0xFF5B6472;
    }

    private int colorAccent() {
        return darkMode ? 0xFF38BDF8 : 0xFF0A1226;
    }

    private int colorAccentPressed() {
        return darkMode ? 0xFF0EA5E9 : 0xFF1B2A4A;
    }

    private int colorOnAccent() {
        return darkMode ? 0xFF07111F : 0xFFFFFFFF;
    }

    private int colorDanger() {
        return darkMode ? 0xFFFF8A80 : 0xFFB71C1C;
    }

    private int colorLogBackground() {
        return darkMode ? 0xFF0F172A : 0xFFF7F8FA;
    }

    /** Warnai ulang seluruh halaman tanpa membuat ulang Activity. */
    private void applyTheme() {
        if (pageScroll != null) {
            pageScroll.setBackgroundColor(colorBackground());
        }
        if (rootLayout != null) {
            applyThemeTo(rootLayout);
        }
        if (progressBar != null) {
            progressBar.setProgressTintList(
                    android.content.res.ColorStateList.valueOf(
                            colorAccent()));
        }
        if (logScroll != null) {
            android.graphics.drawable.GradientDrawable logBg =
                    new android.graphics.drawable.GradientDrawable();
            logBg.setColor(colorLogBackground());
            logBg.setCornerRadius(dp(10));
            logBg.setStroke(Math.max(1, dp(1)), colorBorder());
            logScroll.setBackground(logBg);
        }
        if (themeButton != null) {
            themeButton.setText(THEME_DARK.equals(themeMode)
                    ? "Mode gelap: Aktif"
                    : THEME_LIGHT.equals(themeMode)
                    ? "Mode gelap: Mati"
                    : "Mode gelap: Ikuti sistem");
        }
        getWindow().setStatusBarColor(colorBackground());
        getWindow().setNavigationBarColor(colorBackground());
        int flags = getWindow().getDecorView().getSystemUiVisibility();
        if (darkMode) {
            flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        } else {
            flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        }
        getWindow().getDecorView().setSystemUiVisibility(flags);
    }

    private void applyThemeTo(View view) {
        Object tag = view.getTag();
        if (view instanceof Button) {
            Button button = (Button) view;
            if ("button-primary".equals(tag)) {
                stylePrimary(button);
            } else if ("button-danger".equals(tag)) {
                styleSecondary(button, true);
            } else {
                styleSecondary(button, false);
            }
        } else if (view instanceof RadioButton) {
            RadioButton option = (RadioButton) view;
            option.setTextColor(colorTextPrimary());
            option.setButtonTintList(
                    android.content.res.ColorStateList.valueOf(
                            colorAccent()));
        } else if (view instanceof TextView) {
            TextView text = (TextView) view;
            if ("text-muted".equals(tag)) {
                text.setTextColor(colorTextMuted());
            } else if ("text-secondary".equals(tag)) {
                text.setTextColor(colorTextSecondary());
            } else {
                text.setTextColor(colorTextPrimary());
            }
        }
        if (view instanceof android.view.ViewGroup) {
            android.view.ViewGroup group =
                    (android.view.ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) {
                applyThemeTo(group.getChildAt(i));
            }
        }
    }

    private TextView sectionLabel(String text, int topMarginDp) {
        TextView label = new TextView(this);
        label.setTag("text-primary");
        label.setText(text);
        label.setTextSize(15);
        label.setTypeface(label.getTypeface(),
                android.graphics.Typeface.BOLD);
        label.setTextColor(colorTextPrimary());
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(topMarginDp);
        label.setLayoutParams(params);
        return label;
    }

    private TextView hint(String text) {
        TextView hint = new TextView(this);
        hint.setTag("text-muted");
        hint.setText(text);
        hint.setTextSize(13);
        hint.setTextColor(colorTextMuted());
        hint.setLineSpacing(0, 1.15f);
        hint.setPadding(0, dp(6), 0, 0);
        return hint;
    }

    private LinearLayout.LayoutParams fullWidth(int topMarginDp) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(topMarginDp);
        return params;
    }

    private android.graphics.drawable.GradientDrawable rounded(
            int fill, int stroke, int radiusDp) {
        android.graphics.drawable.GradientDrawable drawable =
                new android.graphics.drawable.GradientDrawable();
        drawable.setColor(fill);
        drawable.setCornerRadius(dp(radiusDp));
        if (stroke != 0) {
            drawable.setStroke(Math.max(1, dp(1)), stroke);
        }
        return drawable;
    }

    private void stylePrimary(Button button) {
        button.setTag("button-primary");
        button.setAllCaps(false);
        button.setSingleLine(false);
        button.setTextSize(18);
        button.setTypeface(button.getTypeface(),
                android.graphics.Typeface.BOLD);
        button.setMinHeight(dp(64));
        button.setPadding(dp(16), dp(14), dp(16), dp(14));
        android.graphics.drawable.StateListDrawable bg =
                new android.graphics.drawable.StateListDrawable();
        bg.addState(new int[]{android.R.attr.state_pressed},
                rounded(colorAccentPressed(), 0, 14));
        bg.addState(new int[]{}, rounded(colorAccent(), 0, 14));
        button.setBackground(bg);
        button.setTextColor(colorOnAccent());
    }

    private void styleSecondary(Button button, boolean danger) {
        button.setTag(danger ? "button-danger" : "button-secondary");
        button.setAllCaps(false);
        button.setSingleLine(false);
        button.setTextSize(15);
        button.setMinHeight(dp(48));
        button.setPadding(dp(16), dp(12), dp(16), dp(12));
        android.graphics.drawable.StateListDrawable bg =
                new android.graphics.drawable.StateListDrawable();
        bg.addState(new int[]{android.R.attr.state_pressed},
                rounded(colorSurfacePressed(), colorBorder(), 12));
        bg.addState(new int[]{},
                rounded(colorSurface(), colorBorder(), 12));
        button.setBackground(bg);
        button.setTextColor(danger ? colorDanger() : colorTextPrimary());
    }

    /** Sesudah Patch ditekan, gulir ke Status agar progres terlihat. */
    private void scrollToStatus() {
        if (pageScroll == null || statusAnchor == null) {
            return;
        }
        pageScroll.post(new Runnable() {
            @Override
            public void run() {
                pageScroll.smoothScrollTo(0,
                        Math.max(0, statusAnchor.getTop() - dp(12)));
            }
        });
    }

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

    /** Status saja; tidak pernah mengunci tombol apa pun. */
    private void setStatus(String status) {
        statusLabel.setText(status);
    }

    private void setStatusUi(final String status) {
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                setStatus(status);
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
        lanes.shutdownNow();
        super.onDestroy();
    }
}
