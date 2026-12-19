package com.smokeydev.ff22lan;

import android.content.Context;
import android.os.Build;
import android.util.AtomicFile;
import android.util.Base64;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.Charset;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.PKCS8EncodedKeySpec;
import java.util.Arrays;
import java.util.UUID;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;
import org.json.JSONException;
import org.json.JSONObject;

/* JADX INFO: loaded from: /home/hatch/workspace/ff22lan-analysis/extract/classes3.dex */
public final class LocalProfile {
    private static final Charset UTF8 = Charset.forName("UTF-8");
    private final AtomicFile file;

    public LocalProfile(Context context) {
        this.file = new AtomicFile(new File(context.getFilesDir(), "lan-profile.json"));
    }

    public synchronized boolean exists() {
        return this.file.getBaseFile().exists();
    }

    public synchronized boolean unlock(String str, char[] cArr) throws JSONException, GeneralSecurityException, IOException {
        if (exists()) return true;
        if (str.matches("[A-Za-z0-9_]{3,16}") && cArr.length >= 8 && cArr.length <= 128) {
            if (exists()) {
                JSONObject jSONObject = read();
                byte[] bArrDecode = Base64.decode(jSONObject.getString("loginSalt"), 0);
                byte[] bArrDecode2 = Base64.decode(jSONObject.getString("loginVerifier"), 0);
                byte[] bArrVerifier = verifier(cArr, bArrDecode, jSONObject.getString("loginKdf"));
                try {
                    boolean z = jSONObject.getString("loginName").equalsIgnoreCase(str) && MessageDigest.isEqual(bArrDecode2, bArrVerifier);
                    Arrays.fill(bArrVerifier, (byte) 0);
                    return z;
                } catch (Throwable th) {
                    Arrays.fill(bArrVerifier, (byte) 0);
                        }
            }
            JSONObject jSONObjectNewProfile = newProfile(new JSONObject().put("nickname", str));
            byte[] bArr = new byte[16];
            new SecureRandom().nextBytes(bArr);
            String str2 = Build.VERSION.SDK_INT >= 26 ? "PBKDF2WithHmacSHA256" : "PBKDF2WithHmacSHA1";
            byte[] bArrVerifier2 = verifier(cArr, bArr, str2);
            try {
                jSONObjectNewProfile.put("loginName", str).put("loginSalt", encode(bArr)).put("loginVerifier", encode(bArrVerifier2)).put("loginKdf", str2);
                save(jSONObjectNewProfile);
                Arrays.fill(bArrVerifier2, (byte) 0);
                return true;
            } catch (Throwable th2) {
                Arrays.fill(bArrVerifier2, (byte) 0);
                throw th2;
            }
        }
        return false;
    }

    private static byte[] verifier(char[] cArr, byte[] bArr, String str) throws GeneralSecurityException {
        PBEKeySpec pBEKeySpec = new PBEKeySpec(cArr, bArr, "PBKDF2WithHmacSHA256".equals(str) ? 600000 : 1300000, 256);
        try {
            return SecretKeyFactory.getInstance(str).generateSecret(pBEKeySpec).getEncoded();
        } finally {
            pBEKeySpec.clearPassword();
        }
    }

    private static JSONObject newProfile(JSONObject jSONObject) throws JSONException, GeneralSecurityException {
        SecureRandom secureRandom = new SecureRandom();
        KeyPairGenerator keyPairGenerator = KeyPairGenerator.getInstance("EC");
        keyPairGenerator.initialize(new ECGenParameterSpec("secp256r1"), secureRandom);
        KeyPair keyPairGenerateKeyPair = keyPairGenerator.generateKeyPair();
        return new JSONObject().put("profileId", UUID.randomUUID().toString()).put("uid", secureRandom.nextInt(900000000) + 100000000).put("revision", 0).put("state", jSONObject).put("publicKey", encode(keyPairGenerateKeyPair.getPublic().getEncoded())).put("privateKey", encode(keyPairGenerateKeyPair.getPrivate().getEncoded()));
    }

    public synchronized JSONObject answerChallenge(String str) throws JSONException, GeneralSecurityException, IOException {
        String string;
        Signature signature;
        if (str == null || !str.matches("[a-f0-9]{64}")) throw new IOException("Invalid LAN challenge");
        {
                JSONObject jSONObject = read();
                PrivateKey privateKeyGeneratePrivate = KeyFactory.getInstance("EC").generatePrivate(new PKCS8EncodedKeySpec(Base64.decode(jSONObject.getString("privateKey"), 0)));
                jSONObject.remove("privateKey");
                jSONObject.remove("loginSalt");
                jSONObject.remove("loginVerifier");
                jSONObject.remove("loginName");
                jSONObject.remove("loginKdf");
                string = jSONObject.toString();
                signature = Signature.getInstance("SHA256withECDSA");
                signature.initSign(privateKeyGeneratePrivate);
                signature.update(("ff22-lan-v1\n" + str + "\n" + string).getBytes(UTF8));
        }
        return new JSONObject().put("nonce", str).put("payload", string).put("signature", encode(signature.sign()));
    }

    public synchronized boolean applySnapshot(JSONObject jSONObject) throws JSONException, IOException {
        JSONObject jSONObject2 = read();
        if (jSONObject2.getString("profileId").equals(jSONObject.getString("profileId")) && jSONObject2.getLong("uid") == jSONObject.getLong("uid") && jSONObject.getLong("revision") > jSONObject2.getLong("revision")) {
            jSONObject2.put("revision", jSONObject.getLong("revision"));
            jSONObject2.put("state", jSONObject.getJSONObject("state"));
            save(jSONObject2);
            return true;
        }
        return false;
    }

    private JSONObject read() throws JSONException, IOException {
        return new JSONObject(new String(this.file.readFully(), UTF8));
    }

    private void save(JSONObject jSONObject) throws IOException {
        FileOutputStream fileOutputStreamStartWrite = this.file.startWrite();
        try {
            fileOutputStreamStartWrite.write(jSONObject.toString().getBytes(UTF8));
            this.file.finishWrite(fileOutputStreamStartWrite);
        } catch (IOException e) {
            this.file.failWrite(fileOutputStreamStartWrite);
            throw e;
        }
    }

    private static String encode(byte[] bArr) {
        return Base64.encodeToString(bArr, 2);
    }
}
