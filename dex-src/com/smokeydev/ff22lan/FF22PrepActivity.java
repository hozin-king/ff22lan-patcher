package com.smokeydev.ff22lan;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.res.AssetFileDescriptor;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.util.Log;
import android.view.View;
import android.view.WindowManager;
import android.widget.Toast;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;

/**
 * Launcher: menyiapkan OBB lalu membuka game.
 * Tanpa layar loading: hanya layar hitam kosong selagi OBB disalin
 * (pertama kali) — tidak ada teks, progress bar, atau splash.
 */
public final class FF22PrepActivity extends Activity {
    private static final String GAME_ACTIVITY = "com.dts.freefireth.FFMainActivity";
    private static final String TAG = "FF22Prep";
    private String obbName;
    private long lastUpdateTime = -1;

    @Override
    protected void onCreate(Bundle bundle) {
        super.onCreate(bundle);
        FullLog.init(this);
        FullLog.stage(TAG, "prep.create",
                "sdk=" + Build.VERSION.SDK_INT + " pkg=" + getPackageName());
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
        View blank = new View(this);
        blank.setBackgroundColor(0xFF000000);
        setContentView(blank);
        new Thread(new Runnable() {
            @Override
            public void run() {
                prepare();
            }
        }, "ff22-prep").start();
    }

    private String getObbName() {
        if (this.obbName != null) {
            return this.obbName;
        }
        int versionCode;
        try {
            PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            versionCode = Build.VERSION.SDK_INT >= 28
                    ? (int) info.getLongVersionCode() : info.versionCode;
            // Cached so prepare() needs no second PackageManager call.
            this.lastUpdateTime = info.lastUpdateTime;
        } catch (Throwable th) {
            versionCode = 2019114971;
        }
        this.obbName = "main." + versionCode + "." + getPackageName() + ".obb";
        return this.obbName;
    }

    private File obbDir() {
        File dir = getObbDir();
        if (dir == null) {
            return new File(Environment.getExternalStorageDirectory(),
                    "Android/obb/" + getPackageName());
        }
        return dir;
    }

    private long assetSize() {
        try {
            AssetFileDescriptor fd = getAssets().openFd("obb.bin");
            try {
                return fd.getLength();
            } finally {
                fd.close();
            }
        } catch (IOException e) {
            return -1L;
        }
    }

    private void prepare() {
        long prepStartedAt = System.currentTimeMillis();
        FullLog.stage(TAG, "prep.begin", "");
        try {
            File dir = obbDir();
            if (!dir.isDirectory() && !dir.mkdirs()) {
                File alt = new File(Environment.getExternalStorageDirectory(),
                        "Android/obb/" + getPackageName());
                alt.mkdirs();
                if (alt.isDirectory()) {
                    dir = alt;
                }
            }
            File target = new File(dir, getObbName());
            long need = assetSize();
            long have = target.length();
            long updated = this.lastUpdateTime;
            if (updated < 0) {
                try {
                    updated = getPackageManager()
                            .getPackageInfo(getPackageName(), 0).lastUpdateTime;
                } catch (Throwable th) {
                    updated = 0;
                }
            }
            Log.i(TAG, "obb target " + target + " need=" + need
                    + " have=" + have);
            FullLog.stage(TAG, "prep.obb.check",
                    "name=" + target.getName() + " need=" + need
                            + " have=" + have
                            + " dirReady=" + dir.isDirectory());
            if (obbReusable(need, have)) {
                // Same size = same shipped OBB: reuse it even when its
                // mtime predates the last app update (reinstall/update
                // bumps lastUpdateTime without changing the OBB).
                // Recopying hundreds of MB for a stale mtime alone was
                // pure launch lag; just refresh the mtime instead. A
                // failed touch still reuses (retry is one cheap stat).
                boolean touched = target.lastModified() >= updated
                        || touchObb(target, updated);
                FullLog.stage(TAG, "prep.obb.reuse",
                        "bytes=" + have + " touched=" + touched);
            } else if (need <= 0) {
                Log.w(TAG, "no obb.bin asset in this build");
                FullLog.stage(TAG, "prep.obb.absent", "need=" + need);
            } else {
                FullLog.stage(TAG, "prep.obb.copy.begin", "bytes=" + need);
                copyObb(dir, target, need);
                FullLog.stage(TAG, "prep.obb.copy.done",
                        "bytes=" + target.length());
            }
        } catch (Throwable th) {
            Log.e(TAG, "prepare failed", th);
            FullLog.e(TAG, "stage=prep.failed", th);
        }
        FullLog.stage(TAG, "prep.done",
                "elapsedMs=" + (System.currentTimeMillis() - prepStartedAt));
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                launchGame();
            }
        });
    }

    /** An existing OBB is reused iff it is exactly the shipped size;
     *  mtime alone never forces a recopy. */
    static boolean obbReusable(long need, long have) {
        return need > 0 && have == need;
    }

    /** Refreshes mtime to at least the app's lastUpdateTime (and now),
     *  so no later check sees the reused OBB as stale. */
    static boolean touchObb(File target, long updated) {
        return target.setLastModified(
                Math.max(updated, System.currentTimeMillis()));
    }

    private void copyObb(File dir, File target, long size) throws IOException {
        dir.mkdirs();
        File part = new File(dir, getObbName() + ".part");
        InputStream in = getAssets().open("obb.bin");
        try {
            FileOutputStream out = new FileOutputStream(part);
            try {
                byte[] buf = new byte[1048576];
                int read;
                while ((read = in.read(buf)) > 0) {
                    out.write(buf, 0, read);
                }
                out.flush();
                out.getFD().sync();
            } finally {
                out.close();
            }
        } finally {
            in.close();
        }
        if (part.length() != size) {
            throw new IOException("short copy: " + part.length() + " of " + size);
        }
        if (target.exists() && !target.delete()) {
            throw new IOException("cannot replace " + target);
        }
        if (!part.renameTo(target)) {
            throw new IOException("cannot rename to " + target);
        }
        Log.i(TAG, "obb ready " + target + " " + target.length());
    }

    private void launchGame() {
        FullLog.stage(TAG, "prep.handoff.game", "activity=" + GAME_ACTIVITY);
        try {
            Intent intent = new Intent();
            intent.setClassName(this, GAME_ACTIVITY);
            intent.addFlags(65536);
            startActivity(intent);
            FullLog.stage(TAG, "prep.handoff.game.started", "");
            FullLog.flush();
            finish();
        } catch (Throwable th) {
            Log.e(TAG, "cannot start game activity", th);
            FullLog.e(TAG, "stage=prep.handoff.game.failed", th);
            Toast.makeText(this, "Cannot start the game: " + th.getMessage(),
                    Toast.LENGTH_LONG).show();
        }
    }
}
