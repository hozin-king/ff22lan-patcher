package com.smokeydev.ff22lan;

import android.R;
import android.app.Activity;
import android.app.Dialog;
import android.content.DialogInterface;
import android.os.Build;
import android.util.Log;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Objects;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

// Basis: SmokeyLogin asli FF22LAN 1.70.0. Satu-satunya perubahan mode
// minimal: open() tidak lagi menampilkan WebView username/password,
// melainkan memakai auto-login patcher pertama. Challenge/admit/sync
// asli di bawah tidak diubah.
public final class SmokeyLogin {
    private static final int LOGIN_BUTTON = 3;
    private static final String TAG = "FF22Login";
    private static final AtomicBoolean showing = new AtomicBoolean();
    private static final AtomicBoolean syncing = new AtomicBoolean();

    private SmokeyLogin() {
    }

    public static void start(final Activity activity, final int i, final boolean z) {
        if (activity == null) {
            return;
        }
        activity.runOnUiThread(new Runnable() { // from class: com.smokeydev.ff22lan.SmokeyLogin$$ExternalSyntheticLambda1
            @Override // java.lang.Runnable
            public final void run() {
                SmokeyLogin.lambda$start$0(z, i, activity);
            }
        });
    }

    static /* synthetic */ void lambda$start$0(boolean z, int i, Activity activity) {
        if (z) {
            return;
        }
        if (i != LOGIN_BUTTON) {
            Toast.makeText(activity, "Tap Sign with Smokey to open SMOKEY Login.", 0).show();
            return;
        }
        if (activity.isFinishing() || !showing.compareAndSet(false, true)) {
            return;
        }
        try {
            open(activity);
        } catch (Exception e) {
            showing.set(false);
            Log.w(TAG, "Cannot open login", e);
            Toast.makeText(activity, "Login offline gagal dibuka.", 0).show();
        }
    }

    private static void open(Activity activity) throws Exception {
        // Metode auto-login patcher pertama yang terbukti masuk lobby:
        // Dialog/WebView dibuat seperti jalur awal tetapi tidak
        // ditampilkan, lalu kredensial tetap langsung disubmit.
        // LocalProfile awal membuka profil lama apa adanya.
        LocalProfile localProfile = new LocalProfile(activity);
        Dialog dialog = new Dialog(activity, 0x103022f);
        WebView webView = new WebView(activity);
        webView.getSettings().setJavaScriptEnabled(true);
        webView.getSettings().setBlockNetworkLoads(true);
        Form form = new Form(activity, dialog, webView, localProfile);
        form.submit("hozinking", "offline123");
    }

    static /* synthetic */ void lambda$open$0(WebView webView, DialogInterface dialogInterface) {
        webView.removeJavascriptInterface("Smokey");
        if (webView.getParent() instanceof ViewGroup) {
            ((ViewGroup) webView.getParent()).removeView(webView);
        }
        webView.destroy();
        showing.set(false);
    }

    /* JADX INFO: Access modifiers changed from: private */
    static final class Form {
        private final Activity activity;
        private boolean authVerified;
        private final Dialog dialog;
        private final WebView page;
        private final LocalProfile profile;
        private final AtomicBoolean working = new AtomicBoolean();

        Form(Activity activity, Dialog dialog, WebView webView, LocalProfile localProfile) {
            this.activity = activity;
            this.dialog = dialog;
            this.page = webView;
            this.profile = localProfile;
        }

        @JavascriptInterface
        public void close() {
            Activity activity = this.activity;
            final Dialog dialog = this.dialog;
            if (dialog == null) {
                return;
            }
            activity.runOnUiThread(new Runnable() { // from class: com.smokeydev.ff22lan.SmokeyLogin$Form$$ExternalSyntheticLambda0
                @Override // java.lang.Runnable
                public final void run() {
                    dialog.dismiss();
                }
            });
        }

        @JavascriptInterface
        public void submit(final String str, String str2) {
            if (str == null || str2 == null || !this.working.compareAndSet(false, true)) {
                return;
            }
            final char[] charArray = str2.toCharArray();
            new Thread(new Runnable() { // from class: com.smokeydev.ff22lan.SmokeyLogin$Form$$ExternalSyntheticLambda2
                @Override // java.lang.Runnable
                public final void run() {
                    Form.this.m2lambda$submit$0$comsmokeydevff22lanSmokeyLogin$Form(str, charArray);
                }
            }, "ff22-login").start();
        }

        /* JADX INFO: renamed from: lambda$submit$0$com-smokeydev-ff22lan-SmokeyLogin$Form, reason: not valid java name */
        /* synthetic */ void m2lambda$submit$0$comsmokeydevff22lanSmokeyLogin$Form(String str, char[] cArr) {
            try {
                try {
                    if (!this.profile.unlock(str.trim(), cArr)) {
                        report("Profil offline tidak bisa dibuka.");
                        Arrays.fill(cArr, (char) 0);
                        this.working.set(false);
                        return;
                    }
                    this.authVerified = true;
                    admit();
                    Arrays.fill(cArr, (char) 0);
                    this.working.set(false);
                } catch (Exception e) {
                    Log.w(SmokeyLogin.TAG, "Offline login unavailable", e);
                    report(this.authVerified ? "Server lokal belum siap. Tunggu sebentar lalu coba lagi." : "Profil offline tidak bisa dibuka.");
                }
            } catch (Throwable th) {
                Arrays.fill(cArr, (char) 0);
                this.working.set(false);
                throw th;
            }
        }

        private void admit() throws Exception {
            JSONObject jSONObjectRequest = SmokeyLogin.request("/lan/admit", this.profile.answerChallenge(SmokeyLogin.request("/lan/challenge", new JSONObject()).getString("nonce")));
            String string = jSONObjectRequest.getString("openId");
            String string2 = jSONObjectRequest.getString("token");
            if (!string.matches("lan:[a-f0-9-]{36}") || !string2.matches("[a-f0-9]{64}")) {
                throw new IllegalStateException("Invalid local session");
            }
            final JSONObject jSONObjectPut = new JSONObject().put("errCode", 0).put("platform", SmokeyLogin.LOGIN_BUTTON).put("mainPlatform", SmokeyLogin.LOGIN_BUTTON).put("openID", string).put("accessToken", string2);
            this.activity.runOnUiThread(new Runnable() {
                @Override
                public final void run() {
                    Form.this.m3lambda$submit$1$comsmokeydevff22lanSmokeyLogin$Form(jSONObjectPut);
                }
            });
        }

        /* JADX INFO: renamed from: lambda$submit$1$com-smokeydev-ff22lan-SmokeyLogin$Form, reason: not valid java name */
        /* synthetic */ void m3lambda$submit$1$comsmokeydevff22lanSmokeyLogin$Form(JSONObject jSONObject) {
            try {
                Class.forName("com.unity3d.player.UnityPlayer").getMethod("UnitySendMessage", String.class, String.class, String.class).invoke(null, "GarenaMSDK", "OnLogin", jSONObject.toString());
                showing.set(false);
                Log.i(SmokeyLogin.TAG, "Offline profile handed to game");
                SmokeyLogin.startSync(this.profile);
            } catch (ReflectiveOperationException e) {
                Log.w(SmokeyLogin.TAG, "Game login callback failed", e);
                report("Login game gagal dimulai. Coba lagi.");
            }
        }

        private void report(final String str) {
            this.activity.runOnUiThread(new Runnable() { // from class: com.smokeydev.ff22lan.SmokeyLogin$Form$$ExternalSyntheticLambda1
                @Override // java.lang.Runnable
                public final void run() {
                    Form.this.m1lambda$report$0$comsmokeydevff22lanSmokeyLogin$Form(str);
                }
            });
        }

        /* JADX INFO: renamed from: lambda$report$0$com-smokeydev-ff22lan-SmokeyLogin$Form, reason: not valid java name */
        /* synthetic */ void m1lambda$report$0$comsmokeydevff22lanSmokeyLogin$Form(String str) {
            showing.set(false);
            Toast.makeText(this.activity, str, Toast.LENGTH_LONG).show();
        }
    }

    /* JADX INFO: Access modifiers changed from: private */
    public static void startSync(final LocalProfile localProfile) {
        if (syncing.compareAndSet(false, true)) {
            Executors.newSingleThreadScheduledExecutor().scheduleWithFixedDelay(new Runnable() { // from class: com.smokeydev.ff22lan.SmokeyLogin$$ExternalSyntheticLambda2
                @Override // java.lang.Runnable
                public final void run() {
                    SmokeyLogin.lambda$startSync$0(localProfile);
                }
            }, 5L, 12L, TimeUnit.SECONDS);
        }
    }

    static /* synthetic */ void lambda$startSync$0(LocalProfile localProfile) {
        try {
            localProfile.applySnapshot(request("/lan/sync", localProfile.answerChallenge(request("/lan/challenge", new JSONObject()).getString("nonce"))));
        } catch (Exception e) {
            Log.d(TAG, "Profile sync waiting for local server");
        }
    }

    /* JADX INFO: Access modifiers changed from: private */
    public static JSONObject request(String str, JSONObject jSONObject) throws Exception {
        HttpURLConnection httpURLConnection = (HttpURLConnection) new URL("http://127.0.0.1:3001" + str).openConnection(Proxy.NO_PROXY);
        try {
            byte[] bytes = jSONObject.toString().getBytes(StandardCharsets.UTF_8);
            httpURLConnection.setConnectTimeout(2500);
            httpURLConnection.setReadTimeout(5000);
            httpURLConnection.setInstanceFollowRedirects(false);
            httpURLConnection.setRequestMethod("POST");
            httpURLConnection.setRequestProperty("Content-Type", "application/json");
            httpURLConnection.setRequestProperty("Connection", "close");
            httpURLConnection.setFixedLengthStreamingMode(bytes.length);
            httpURLConnection.setDoOutput(true);
            OutputStream outputStream = httpURLConnection.getOutputStream();
            try {
                outputStream.write(bytes);
                if (outputStream != null) {
                    outputStream.close();
                }
                int responseCode = httpURLConnection.getResponseCode();
                if (responseCode != 200) {
                    throw new IOException("Local login returned " + responseCode);
                }
                InputStream inputStream = httpURLConnection.getInputStream();
                try {
                    JSONObject jSONObject2 = new JSONObject(new String(read(inputStream, 655360), StandardCharsets.UTF_8));
                    if (inputStream != null) {
                        inputStream.close();
                    }
                    httpURLConnection.disconnect();
                    return jSONObject2;
                } catch (Throwable th) {
                    if (inputStream != null) {
                        try {
                            inputStream.close();
                        } catch (Throwable th2) {
                            /* abaikan error tutup */
                        }
                    }
                    throw th;
                }
            } catch (Throwable th3) {
                if (outputStream != null) {
                    try {
                        outputStream.close();
                    } catch (Throwable th4) {
                        /* abaikan error tutup */
                    }
                }
                throw th3;
            }
        } catch (Throwable th5) {
            httpURLConnection.disconnect();
            throw th5;
        }
    }

    private static byte[] read(InputStream inputStream, int i) throws Exception {
        ByteArrayOutputStream byteArrayOutputStream = new ByteArrayOutputStream();
        byte[] bArr = new byte[4096];
        while (true) {
            int i2 = inputStream.read(bArr);
            if (i2 != -1) {
                if (byteArrayOutputStream.size() + i2 > i) {
                    throw new IOException("Response too large");
                }
                byteArrayOutputStream.write(bArr, 0, i2);
            } else {
                return byteArrayOutputStream.toByteArray();
            }
        }
    }
}
