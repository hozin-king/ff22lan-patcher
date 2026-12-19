import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

import id.hozinking.ff22lanpatcher.core.PatcherCore;

/**
 * Uji desktop: java TestMain <apkSumber> <apkHasil> <dirAssetsPatch> [kesulitan|minimal|minimal-gm]
 * dirAssetsPatch berisi classes3.dex, keystore.p12, ff22patch/*
 */
public class TestMain {
    public static void main(String[] args) throws Exception {
        final File source = new File(args[0]);
        final File dest = new File(args[1]);
        final File assetsDir = new File(args[2]);

        PatcherCore.PatchOptions options = new PatcherCore.PatchOptions();
        if (args.length > 3) {
            if ("minimal-gm".equals(args[3])) {
                options.minimalGm = true;
            } else if ("minimal".equals(args[3])) {
                options.minimal = true;
            } else {
                options.trainingDifficulty = args[3];
            }
        }
        PatcherCore.Result result = PatcherCore.patch(
                new PatcherCore.InputSupplier() {
                    public InputStream open() throws IOException {
                        return new FileInputStream(source);
                    }
                },
                new PatcherCore.OutputSupplier() {
                    public OutputStream open() throws IOException {
                        return new FileOutputStream(dest);
                    }
                },
                new PatcherCore.PatchAssets() {
                    public InputStream openClasses3Dex() throws IOException {
                        return new FileInputStream(new File(assetsDir, "classes3.dex"));
                    }

                    public List<String> listOverlay() throws IOException {
                        List<String> out = new ArrayList<String>();
                        collect(new File(assetsDir, "ff22patch"), "", out);
                        Collections.sort(out);
                        return out;
                    }

                    private void collect(File dir, String rel, List<String> out) {
                        File[] children = dir.listFiles();
                        if (children == null) return;
                        for (File child : children) {
                            String childRel = rel.length() == 0
                                    ? child.getName() : rel + "/" + child.getName();
                            if (child.isDirectory()) {
                                collect(child, childRel, out);
                            } else {
                                out.add(childRel);
                            }
                        }
                    }

                    public InputStream openOverlay(String relativeName) throws IOException {
                        return new FileInputStream(
                                new File(new File(assetsDir, "ff22patch"), relativeName));
                    }

                    public InputStream openMinimalClasses3Dex() throws IOException {
                        return new FileInputStream(new File(assetsDir, "classes3-minimal.dex"));
                    }

                    public InputStream openMinimalGmClasses3Dex() throws IOException {
                        return new FileInputStream(new File(assetsDir, "classes3-minimal-gm.dex"));
                    }

                    public List<String> listMinimalGmOverlay() throws IOException {
                        List<String> out = new ArrayList<String>();
                        collect(new File(assetsDir, "ff22patch-minimal-gm"), "", out);
                        Collections.sort(out);
                        return out;
                    }

                    public InputStream openMinimalGmOverlay(String relativeName)
                            throws IOException {
                        return new FileInputStream(new File(
                                new File(assetsDir, "ff22patch-minimal-gm"),
                                relativeName));
                    }



                    public InputStream openKeystore() throws IOException {
                        return new FileInputStream(new File(assetsDir, "keystore.p12"));
                    }
                },
                new File(System.getProperty("java.io.tmpdir")),
                new PatcherCore.Listener() {
                    public void onProgress(int percent, String message) {
                        System.out.println("progress " + percent + "% " + message);
                    }

                    public void onLog(String message) {
                        System.out.println("log: " + message);
                    }
                }, options);
        System.out.println("RESULT package=" + result.detectedPackage
                + " copied=" + result.entriesCopied
                + " sigSkipped=" + result.entriesSkippedSignature
                + " classes3Replaced=" + result.classes3Replaced
                + " overlay=" + result.overlayAdded
                + " matchServerPresent=" + result.matchServerPresent
                + " matchPatches=" + result.matchServerPatchesApplied
                + " matchAlready=" + result.matchServerPatchesAlreadyApplied
                + " difficulty=" + result.trainingDifficulty
                + " minimal=" + result.minimal
                + " outputBytes=" + result.outputBytes);
    }
}
