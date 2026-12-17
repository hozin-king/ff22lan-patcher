package com.smokeydev.ff22lan;

import android.content.Context;
import android.util.Log;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;

/** Applies small server overlay files shipped by FF22 Patcher. */
final class PatchOverlay {
    private static final String TAG = "FF22Patch";

    private PatchOverlay() {}

    static String difficulty(Context context) {
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(
                context.getAssets().open("ff22patch/training-difficulty.txt"), "UTF-8"))) {
            String line;
            while ((line = reader.readLine()) != null) {
                String t = line.trim().toLowerCase();
                if (t.equals("diam") || t.equals("santai") || t.equals("normal") || t.equals("brutal")) return t;
            }
        } catch (Throwable ignored) {}
        return "normal";
    }

    static String difficultyValue(Context context) {
        String t = difficulty(context);
        if (t.equals("diam")) return "-1";
        if (t.equals("santai")) return "0";
        return "2"; // normal+brutal: bot pintar (difficulty 2)
    }

    static void apply(Context context, File serverDir) {
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(
                context.getAssets().open("ff22patch/index.txt"), "UTF-8"))) {
            String line;
            int count = 0;
            while ((line = reader.readLine()) != null) {
                line = line.trim();
                if (line.isEmpty() || line.startsWith("#")) continue;
                int eq = line.indexOf('=');
                if (eq <= 0) continue;
                String src = line.substring(0, eq).trim();
                String dst = line.substring(eq + 1).trim();
                if (dst.contains("..")) continue;
                File out = new File(serverDir, dst);
                File parent = out.getParentFile();
                if (parent != null) parent.mkdirs();
                try (InputStream in = context.getAssets().open("ff22patch/" + src);
                     FileOutputStream fos = new FileOutputStream(out)) {
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) != -1) fos.write(buf, 0, n);
                }
                count++;
            }
            Log.i(TAG, "server overlay applied: " + count + " files");
        } catch (Throwable t) {
            Log.w(TAG, "server overlay skipped: " + t.getMessage());
        }
    }
}
