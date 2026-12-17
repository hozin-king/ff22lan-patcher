package id.hozinking.ff22lanpatcher.core;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.cert.Certificate;
import java.util.ArrayList;
import java.util.List;

/**
 * Penandatangan APK Signature Scheme v2 murni Java (tanpa library eksternal).
 *
 * Mengikuti spesifikasi resmi Android:
 *  - Digest dihitung per section (isi entri ZIP, Central Directory, EOCD
 *    dengan offset CD diganti offset APK Signing Block), tiap section
 *    dipecah menjadi chunk 1 MiB.
 *  - Digest chunk  = SHA-256(0xA5 || uint32LE(panjang chunk) || chunk)
 *  - Digest akhir  = SHA-256(0x5A || uint32LE(jumlah chunk) || digest chunk...)
 *  - Algoritma tanda tangan: RSASSA-PKCS1-v1_5 dengan SHA-256 (ID 0x0103).
 */
public final class ApkSignerV2 {

    public static final int SIG_ALG_RSA_PKCS1_SHA256 = 0x0103;
    private static final int V2_BLOCK_ID = 0x7109871a;
    private static final byte[] SIGNING_BLOCK_MAGIC = new byte[]{
            'A', 'P', 'K', ' ', 'S', 'i', 'g', ' ', 'B', 'l', 'o', 'c', 'k', ' ', '4', '2'};
    private static final int CHUNK_SIZE = 1024 * 1024;

    private ApkSignerV2() {
    }

    /**
     * Penghitung digest v2 yang bisa diberi makan secara streaming.
     * Panggil {@link #nextSection()} di batas tiap section agar chunk
     * 1 MiB dimulai ulang per section, sesuai spesifikasi.
     */
    public static final class ChunkDigester {
        private final List<byte[]> chunkDigests = new ArrayList<byte[]>();
        private int chunkFill = 0;
        // Chunk dibuffer (maks. 1 MiB) karena prefix digest chunk memuat
        // panjang chunk, yang baru diketahui saat chunk selesai.
        private final byte[] buffer = new byte[CHUNK_SIZE];

        public ChunkDigester() {
        }

        public void update(byte[] data, int off, int len) throws Exception {
            int pos = off;
            int remaining = len;
            while (remaining > 0) {
                int take = Math.min(remaining, CHUNK_SIZE - chunkFill);
                System.arraycopy(data, pos, buffer, chunkFill, take);
                chunkFill += take;
                pos += take;
                remaining -= take;
                if (chunkFill == CHUNK_SIZE) {
                    flushChunk();
                }
            }
        }

        public void update(int b) throws Exception {
            buffer[chunkFill++] = (byte) b;
            if (chunkFill == CHUNK_SIZE) {
                flushChunk();
            }
        }

        /** Akhiri section saat ini; chunk berikutnya mulai dari kosong. */
        public void nextSection() throws Exception {
            if (chunkFill > 0) {
                flushChunk();
            }
        }

        private void flushChunk() throws Exception {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            md.update((byte) 0xa5);
            md.update(le32(chunkFill));
            md.update(buffer, 0, chunkFill);
            chunkDigests.add(md.digest());
            chunkFill = 0;
        }

        public byte[] finish() throws Exception {
            nextSection();
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            md.update((byte) 0x5a);
            md.update(le32(chunkDigests.size()));
            for (byte[] d : chunkDigests) {
                md.update(d);
            }
            return md.digest();
        }
    }

    /**
     * Bangun APK Signing Block lengkap (siap ditulis di antara isi entri
     * ZIP dan Central Directory).
     *
     * @param contentDigest digest v2 dari {@link ChunkDigester#finish()}
     * @param privateKey    kunci privat RSA
     * @param certificate   sertifikat X.509 pemilik kunci
     */
    public static byte[] buildSigningBlock(byte[] contentDigest,
                                           PrivateKey privateKey,
                                           Certificate certificate) throws Exception {
        // --- signed data ---
        ByteArrayOutputStream digestRecord = new ByteArrayOutputStream();
        digestRecord.write(le32(SIG_ALG_RSA_PKCS1_SHA256));
        writeLengthPrefixed(digestRecord, contentDigest);

        ByteArrayOutputStream digestsSeq = new ByteArrayOutputStream();
        writeLengthPrefixed(digestsSeq, digestRecord.toByteArray());

        ByteArrayOutputStream certsSeq = new ByteArrayOutputStream();
        writeLengthPrefixed(certsSeq, certificate.getEncoded());

        ByteArrayOutputStream signedData = new ByteArrayOutputStream();
        writeLengthPrefixed(signedData, digestsSeq.toByteArray());
        writeLengthPrefixed(signedData, certsSeq.toByteArray());
        writeLengthPrefixed(signedData, new byte[0]); // additional attributes: kosong
        byte[] signedDataBytes = signedData.toByteArray();

        // --- tanda tangan atas signed data ---
        Signature signer = Signature.getInstance("SHA256withRSA");
        signer.initSign(privateKey);
        signer.update(signedDataBytes);
        byte[] signatureBytes = signer.sign();

        ByteArrayOutputStream signatureRecord = new ByteArrayOutputStream();
        signatureRecord.write(le32(SIG_ALG_RSA_PKCS1_SHA256));
        writeLengthPrefixed(signatureRecord, signatureBytes);
        ByteArrayOutputStream signaturesSeq = new ByteArrayOutputStream();
        writeLengthPrefixed(signaturesSeq, signatureRecord.toByteArray());

        // --- satu signer: lp(signed data) || lp(signatures) || lp(public key) ---
        ByteArrayOutputStream signerBlock = new ByteArrayOutputStream();
        writeLengthPrefixed(signerBlock, signedDataBytes);
        writeLengthPrefixed(signerBlock, signaturesSeq.toByteArray());
        writeLengthPrefixed(signerBlock, certificate.getPublicKey().getEncoded());

        // --- nilai blok v2: length-prefixed sequence of length-prefixed
        // signers (ada bungkus luar untuk keseluruhan urutan signer) ---
        ByteArrayOutputStream signersSeq = new ByteArrayOutputStream();
        writeLengthPrefixed(signersSeq, signerBlock.toByteArray());
        ByteArrayOutputStream v2Value = new ByteArrayOutputStream();
        writeLengthPrefixed(v2Value, signersSeq.toByteArray());
        byte[] v2ValueBytes = v2Value.toByteArray();

        // --- pasangan ID-value ---
        ByteArrayOutputStream pair = new ByteArrayOutputStream();
        pair.write(le64(4L + v2ValueBytes.length));
        pair.write(le32(V2_BLOCK_ID));
        pair.write(v2ValueBytes);
        byte[] pairBytes = pair.toByteArray();

        // --- blok utuh: size, pairs, size, magic ---
        long blockSizeExcludingFirstField = pairBytes.length + 8L + SIGNING_BLOCK_MAGIC.length;
        ByteArrayOutputStream block = new ByteArrayOutputStream();
        block.write(le64(blockSizeExcludingFirstField));
        block.write(pairBytes);
        block.write(le64(blockSizeExcludingFirstField));
        block.write(SIGNING_BLOCK_MAGIC);
        return block.toByteArray();
    }

    private static void writeLengthPrefixed(ByteArrayOutputStream out, byte[] data)
            throws IOException {
        out.write(le32(data.length));
        out.write(data);
    }

    static byte[] le32(int v) {
        return new byte[]{
                (byte) v, (byte) (v >>> 8), (byte) (v >>> 16), (byte) (v >>> 24)};
    }

    static byte[] le64(long v) {
        byte[] b = new byte[8];
        for (int i = 0; i < 8; i++) {
            b[i] = (byte) (v >>> (8 * i));
        }
        return b;
    }
}
