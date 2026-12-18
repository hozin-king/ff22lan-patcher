package id.hozinking.ff22lanpatcher.core.module;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

/** Registry modul patch. Pemilihan fail-closed: nol/ambigu = ditolak. */
public final class ModuleRegistry {
    private final List<PatchModule> modules = new ArrayList<PatchModule>();

    public static ModuleRegistry builtIns() {
        ModuleRegistry registry = new ModuleRegistry();
        registry.register(new Ff22Lan170Module());
        return registry;
    }

    public synchronized void register(PatchModule module) {
        if (module == null || module.id() == null || module.id().length() == 0) {
            throw new IllegalArgumentException("Modul patch tidak valid.");
        }
        for (PatchModule existing : modules) {
            if (existing.id().equals(module.id())) {
                throw new IllegalArgumentException("ID modul duplikat: " + module.id());
            }
        }
        modules.add(module);
    }

    public synchronized List<PatchModule> modules() {
        return Collections.unmodifiableList(new ArrayList<PatchModule>(modules));
    }

    public synchronized List<ModuleMatch> evaluateAll(ApkIdentity identity) {
        List<ModuleMatch> matches = new ArrayList<ModuleMatch>();
        for (PatchModule module : modules) {
            ModuleMatch match = module.evaluate(identity);
            if (match == null) {
                match = new ModuleMatch(module).reject("evaluasi modul kosong");
            }
            matches.add(match);
        }
        Collections.sort(matches, new Comparator<ModuleMatch>() {
            public int compare(ModuleMatch a, ModuleMatch b) {
                int byScore = b.score - a.score;
                if (byScore != 0) return byScore;
                return b.module.priority() - a.module.priority();
            }
        });
        return matches;
    }

    public ModuleMatch select(ApkIdentity identity) throws IOException {
        return select(identity, null);
    }

    public ModuleMatch select(ApkIdentity identity, String requestedModuleId)
            throws IOException {
        if (identity == null) {
            throw new IOException("Identitas APK kosong; patch dibatalkan.");
        }
        if (!identity.duplicateEntries.isEmpty()) {
            throw new IOException("APK mempunyai entri duplikat "
                    + identity.duplicateEntries + "; patch dibatalkan demi keamanan.");
        }
        List<ModuleMatch> accepted = new ArrayList<ModuleMatch>();
        List<ModuleMatch> all = evaluateAll(identity);
        for (ModuleMatch match : all) {
            if (requestedModuleId != null
                    && !requestedModuleId.equals(match.module.id())) {
                continue;
            }
            if (match.accepted()) {
                accepted.add(match);
            }
        }
        if (accepted.isEmpty()) {
            throw new IOException("Tidak ada modul patch yang cocok untuk APK ini ("
                    + identity.summary() + "). " + describeAll(all)
                    + " APK tidak diubah.");
        }
        if (accepted.size() > 1
                && accepted.get(0).score == accepted.get(1).score
                && accepted.get(0).module.priority()
                        == accepted.get(1).module.priority()) {
            throw new IOException("Modul patch ambigu untuk APK ini: "
                    + accepted.get(0).module.id() + " dan "
                    + accepted.get(1).module.id()
                    + ". Patch dibatalkan demi keamanan.");
        }
        return accepted.get(0);
    }

    private static String describeAll(List<ModuleMatch> matches) {
        StringBuilder out = new StringBuilder();
        for (ModuleMatch match : matches) {
            if (out.length() > 0) out.append(" | ");
            out.append(match.describe());
        }
        return out.toString();
    }
}
