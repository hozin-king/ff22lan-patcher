package id.hozinking.ff22lanpatcher.core.module;

import java.util.ArrayList;
import java.util.List;

/** Hasil penilaian satu modul terhadap identitas APK. */
public final class ModuleMatch {
    public final PatchModule module;
    public int score;
    public final List<String> reasons = new ArrayList<String>();
    public final List<String> rejections = new ArrayList<String>();

    public ModuleMatch(PatchModule module) {
        this.module = module;
    }

    public boolean accepted() {
        return rejections.isEmpty() && score > 0;
    }

    public ModuleMatch accept(int points, String reason) {
        score += points;
        reasons.add(reason);
        return this;
    }

    public ModuleMatch reject(String reason) {
        rejections.add(reason);
        return this;
    }

    public String describe() {
        StringBuilder out = new StringBuilder();
        out.append(module.id()).append(" skor=").append(score);
        if (!reasons.isEmpty()) {
            out.append(" cocok: ").append(join(reasons));
        }
        if (!rejections.isEmpty()) {
            out.append(" ditolak: ").append(join(rejections));
        }
        return out.toString();
    }

    private static String join(List<String> values) {
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < values.size(); i++) {
            if (i > 0) out.append("; ");
            out.append(values.get(i));
        }
        return out.toString();
    }
}
