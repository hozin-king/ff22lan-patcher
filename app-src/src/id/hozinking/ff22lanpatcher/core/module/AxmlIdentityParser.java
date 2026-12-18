package id.hozinking.ff22lanpatcher.core.module;

import java.io.IOException;
import java.nio.charset.Charset;
import java.util.ArrayList;
import java.util.List;

/** Parser binary AndroidManifest.xml secukupnya untuk identitas APK. */
public final class AxmlIdentityParser {
    private static final Charset UTF8 = Charset.forName("UTF-8");
    private static final Charset UTF16LE = Charset.forName("UTF-16LE");
    private static final int TYPE_STRING = 0x03;
    private static final int TYPE_INT_DEC = 0x10;
    private static final int TYPE_INT_HEX = 0x11;

    private AxmlIdentityParser() {
    }

    public static void parseInto(byte[] axml, ApkIdentity identity) throws IOException {
        if (axml == null || axml.length < 8 || u16(axml, 0) != 0x0003) {
            throw new IOException("AndroidManifest.xml bukan binary AXML yang valid.");
        }
        List<String> strings = null;
        int offset = u16(axml, 2);
        while (offset + 8 <= axml.length) {
            int chunkType = u16(axml, offset);
            int chunkSize = u32(axml, offset + 4);
            if (chunkSize < 8 || offset + chunkSize > axml.length) {
                throw new IOException("Chunk AXML rusak pada offset " + offset + ".");
            }
            if (chunkType == 0x0001) {
                strings = parseStringPool(axml, offset);
            } else if (chunkType == 0x0102 && strings != null) {
                if (parseStartElement(axml, offset, strings, identity)) {
                    return;
                }
            }
            offset += chunkSize;
        }
        throw new IOException("Elemen manifest tidak ditemukan di AXML.");
    }

    private static boolean parseStartElement(byte[] data, int base,
                                             List<String> strings,
                                             ApkIdentity identity) throws IOException {
        // ResXMLTree_node (16) + ResXMLTree_attrExt (20).
        if (base + 36 > data.length) {
            throw new IOException("Elemen AXML terpotong.");
        }
        String element = stringAt(strings, u32(data, base + 20));
        if (!"manifest".equals(element)) {
            return false;
        }
        int attributeStart = u16(data, base + 24);
        int attributeSize = u16(data, base + 26);
        int attributeCount = u16(data, base + 28);
        int attributes = base + 16 + attributeStart;
        if (attributeSize < 20 || attributes < base
                || attributes + attributeCount * attributeSize > data.length) {
            throw new IOException("Atribut manifest AXML rusak.");
        }
        for (int i = 0; i < attributeCount; i++) {
            int attr = attributes + i * attributeSize;
            String name = stringAt(strings, u32(data, attr + 4));
            int rawValue = u32(data, attr + 8);
            int dataType = data[attr + 15] & 0xFF;
            int value = u32(data, attr + 16);
            if ("package".equals(name)) {
                identity.packageName = stringValue(strings, rawValue, dataType, value);
            } else if ("versionName".equals(name)) {
                identity.versionName = stringValue(strings, rawValue, dataType, value);
            } else if ("versionCode".equals(name)) {
                if (dataType == TYPE_INT_DEC || dataType == TYPE_INT_HEX) {
                    identity.versionCode = value & 0xFFFFFFFFL;
                } else {
                    String text = stringValue(strings, rawValue, dataType, value);
                    try {
                        identity.versionCode = Long.parseLong(text);
                    } catch (RuntimeException e) {
                        throw new IOException("versionCode manifest tidak valid: " + text);
                    }
                }
            }
        }
        if (identity.packageName == null || identity.packageName.length() == 0) {
            throw new IOException("Package tidak terbaca dari AndroidManifest.xml.");
        }
        return true;
    }

    private static String stringValue(List<String> strings, int rawValue,
                                      int dataType, int value) {
        if (rawValue != -1) {
            return stringAt(strings, rawValue);
        }
        if (dataType == TYPE_STRING) {
            return stringAt(strings, value);
        }
        return null;
    }

    private static String stringAt(List<String> strings, int index) {
        if (index < 0 || index >= strings.size()) {
            return null;
        }
        return strings.get(index);
    }

    private static List<String> parseStringPool(byte[] data, int base) throws IOException {
        if (base + 28 > data.length) {
            throw new IOException("String pool AXML terpotong.");
        }
        int stringCount = u32(data, base + 8);
        int flags = u32(data, base + 16);
        int stringsStart = u32(data, base + 20);
        boolean utf8 = (flags & 0x100) != 0;
        int offsetsBase = base + u16(data, base + 2);
        if (stringCount < 0 || stringCount > 1000000
                || offsetsBase + stringCount * 4 > data.length) {
            throw new IOException("String pool AXML tidak valid.");
        }
        List<String> out = new ArrayList<String>(stringCount);
        for (int i = 0; i < stringCount; i++) {
            int pos = base + stringsStart + u32(data, offsetsBase + i * 4);
            if (pos < 0 || pos >= data.length) {
                out.add(null);
                continue;
            }
            out.add(utf8 ? readUtf8String(data, pos) : readUtf16String(data, pos));
        }
        return out;
    }

    private static String readUtf8String(byte[] data, int pos) throws IOException {
        int[] p = new int[]{pos};
        readUtf8Length(data, p);
        int byteLen = readUtf8Length(data, p);
        int start = p[0];
        if (byteLen < 0 || start + byteLen > data.length) {
            throw new IOException("String UTF-8 AXML rusak.");
        }
        return new String(data, start, byteLen, UTF8);
    }

    private static int readUtf8Length(byte[] data, int[] p) throws IOException {
        if (p[0] >= data.length) throw new IOException("String AXML terpotong.");
        int b = data[p[0]++] & 0xFF;
        if ((b & 0x80) != 0) {
            if (p[0] >= data.length) throw new IOException("String AXML terpotong.");
            b = ((b & 0x7F) << 8) | (data[p[0]++] & 0xFF);
        }
        return b;
    }

    private static String readUtf16String(byte[] data, int pos) throws IOException {
        if (pos + 2 > data.length) throw new IOException("String AXML terpotong.");
        int len = u16(data, pos);
        pos += 2;
        if ((len & 0x8000) != 0) {
            if (pos + 2 > data.length) throw new IOException("String AXML terpotong.");
            len = ((len & 0x7FFF) << 16) | u16(data, pos);
            pos += 2;
        }
        if (len < 0 || pos + len * 2 > data.length) {
            throw new IOException("String UTF-16 AXML rusak.");
        }
        return new String(data, pos, len * 2, UTF16LE);
    }

    private static int u16(byte[] data, int offset) {
        return (data[offset] & 0xFF) | ((data[offset + 1] & 0xFF) << 8);
    }

    private static int u32(byte[] data, int offset) {
        return (data[offset] & 0xFF)
                | ((data[offset + 1] & 0xFF) << 8)
                | ((data[offset + 2] & 0xFF) << 16)
                | ((data[offset + 3] & 0xFF) << 24);
    }
}
