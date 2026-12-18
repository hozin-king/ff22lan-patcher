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

/* JADX INFO: loaded from: /home/hatch/workspace/ff22lan-analysis/extract/classes3.dex */
public final class SmokeyLogin {
    private static final int LOGIN_BUTTON = 3;
    private static final String TAG = "FF22Login";
    private static final AtomicBoolean showing = new AtomicBoolean();
    private static final AtomicBoolean syncing = new AtomicBoolean();

    private SmokeyLogin() {
    }

    public static void start(final Activity activity, final int i, final boolean z) {
        if (activity == null) {
            FullLog.stage(TAG, "login.start.ignored", "reason=nullActivity");
            return;
        }
        FullLog.init(activity);
        FullLog.stage(TAG, "login.start.called",
                "button=" + i + " suppressed=" + z);
        activity.runOnUiThread(new Runnable() { // from class: com.smokeydev.ff22lan.SmokeyLogin$$ExternalSyntheticLambda1
            @Override // java.lang.Runnable
            public final void run() {
                SmokeyLogin.lambda$start$0(z, i, activity);
            }
        });
    }

    static /* synthetic */ void lambda$start$0(boolean z, int i, Activity activity) {
        if (z) {
            FullLog.stage(TAG, "login.start.ignored", "reason=suppressed");
            return;
        }
        if (i != LOGIN_BUTTON) {
            FullLog.stage(TAG, "login.start.ignored",
                    "reason=notLoginButton button=" + i);
            Toast.makeText(activity, "Tap Sign with Smokey to open SMOKEY Login.", 0).show();
            return;
        }
        if (activity.isFinishing() || !showing.compareAndSet(false, true)) {
            FullLog.stage(TAG, "login.start.ignored",
                    "reason=finishingOrAlreadyShowing finishing="
                            + activity.isFinishing());
            return;
        }
        try {
            FullLog.stage(TAG, "login.open.begin", "");
            open(activity);
        } catch (Exception e) {
            showing.set(false);
            Log.w(TAG, "Cannot open login", e);
            FullLog.e(TAG, "stage=login.open.failed", e);
            Toast.makeText(activity, "Could not open SMOKEY Login.", 0).show();
        }
    }

    private static void open(Activity activity) throws Exception {
        // Auto-login senyap: tanpa dialog/loading apa pun di layar.
        // Isi profil/kredensial tidak pernah dilog, hanya tahapnya.
        FullLog.stage(TAG, "login.profile.construct.begin", "");
        LocalProfile localProfile = new LocalProfile(activity);
        FullLog.stage(TAG, "login.profile.construct.done", "");
        Dialog dialog = new Dialog(activity, 0x103022f);
        WebView webView = new WebView(activity);
        webView.getSettings().setJavaScriptEnabled(true);
        webView.getSettings().setBlockNetworkLoads(true);
        Form form = new Form(activity, dialog, webView, localProfile);
        FullLog.stage(TAG, "login.autoSubmit.handoff", "");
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
            Objects.requireNonNull(dialog);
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
                FullLog.stage(SmokeyLogin.TAG, "login.submit.ignored",
                        "reason=nullOrAlreadyWorking");
                return;
            }
            FullLog.stage(SmokeyLogin.TAG, "login.submit.accepted", "");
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
                    FullLog.stage(SmokeyLogin.TAG, "login.profile.unlock.begin", "");
                    if (!this.profile.unlock(str.trim(), cArr)) {
                        FullLog.stage(SmokeyLogin.TAG,
                                "login.profile.unlock.rejected", "");
                        report("Check your username and password. New usernames use 3–16 letters, numbers or underscores.");
                        Arrays.fill(cArr, (char) 0);
                        this.working.set(false);
                        return;
                    }
                    this.authVerified = true;
                    FullLog.stage(SmokeyLogin.TAG, "login.profile.unlock.done", "");
                    // Nonce/openId/token tidak pernah dilog; hanya tahap
                    // dan hasil cek formatnya.
                    FullLog.stage(SmokeyLogin.TAG, "login.challenge.begin", "");
                    JSONObject challenge = SmokeyLogin.request("/lan/challenge", new JSONObject());
                    FullLog.stage(SmokeyLogin.TAG, "login.challenge.done", "");
                    FullLog.stage(SmokeyLogin.TAG, "login.admit.begin", "");
                    JSONObject jSONObjectRequest = SmokeyLogin.request("/lan/admit", this.profile.answerChallenge(challenge.getString("nonce")));
                    FullLog.stage(SmokeyLogin.TAG, "login.admit.done", "");
                    String string = jSONObjectRequest.getString("openId");
                    String string2 = jSONObjectRequest.getString("token");
                    boolean formatOk = string.matches("lan:[a-f0-9-]{36}")
                            && string2.matches("[a-f0-9]{64}");
                    FullLog.stage(SmokeyLogin.TAG, "login.session.formatCheck",
                            "formatOk=" + formatOk);
                    if (!formatOk) {
                        throw new IllegalStateException("Invalid local session");
                    }
                    final JSONObject jSONObjectPut = new JSONObject().put("errCode", 0).put("platform", SmokeyLogin.LOGIN_BUTTON).put("mainPlatform", SmokeyLogin.LOGIN_BUTTON).put("openID", string).put("accessToken", string2);
                    FullLog.stage(SmokeyLogin.TAG, "login.handoff.unity.queued", "");
                    this.activity.runOnUiThread(new Runnable() { // from class: com.smokeydev.ff22lan.SmokeyLogin$Form$$ExternalSyntheticLambda3
                        @Override // java.lang.Runnable
                        public final void run() {
                            Form.this.m3lambda$submit$1$comsmokeydevff22lanSmokeyLogin$Form(jSONObjectPut);
                        }
                    });
                    Arrays.fill(cArr, (char) 0);
                    this.working.set(false);
                } catch (Exception e) {
                    Log.w(SmokeyLogin.TAG, "Offline login unavailable", e);
                    FullLog.e(SmokeyLogin.TAG,
                            "stage=login.submit.failed authVerified="
                                    + this.authVerified, e);
                    report(this.authVerified ? "Local server is unavailable. Wait a moment and try again." : "Could not open the saved account.");
                }
            } catch (Throwable th) {
                Arrays.fill(cArr, (char) 0);
                this.working.set(false);
                throw th;
            }
        }

        /* JADX INFO: renamed from: lambda$submit$1$com-smokeydev-ff22lan-SmokeyLogin$Form, reason: not valid java name */
        /* synthetic */ void m3lambda$submit$1$comsmokeydevff22lanSmokeyLogin$Form(JSONObject jSONObject) {
            {
                try {
                    FullLog.stage(SmokeyLogin.TAG, "login.handoff.unity.begin",
                            "target=GarenaMSDK method=OnLogin");
                    Class.forName("com.unity3d.player.UnityPlayer").getMethod("UnitySendMessage", String.class, String.class, String.class).invoke(null, "GarenaMSDK", "OnLogin", jSONObject.toString());
                    showing.set(false);
                    Log.i(SmokeyLogin.TAG, "Offline profile handed to game");
                    FullLog.stage(SmokeyLogin.TAG, "login.handoff.unity.done", "");
                    FullLog.flush();
                    SmokeyLogin.startSync(this.profile);
                } catch (ReflectiveOperationException e) {
                    Log.w(SmokeyLogin.TAG, "Game login callback failed", e);
                    FullLog.e(SmokeyLogin.TAG,
                            "stage=login.handoff.unity.failed", e);
                    report("Game login could not start. Try again.");
                }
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
            FullLog.stage(SmokeyLogin.TAG, "login.report.shown",
                    "message=" + str);
            showing.set(false);
            Toast.makeText(this.activity, str, Toast.LENGTH_LONG).show();
        }
    }

    /* JADX INFO: Access modifiers changed from: private */
    public static void startSync(final LocalProfile localProfile) {
        FullLog.stage(TAG, "login.sync.start.called",
                "alreadySyncing=" + syncing.get());
        if (syncing.compareAndSet(false, true)) {
            FullLog.stage(TAG, "login.sync.scheduled",
                    "initialDelaySec=5 periodSec=12");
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
            FullLog.d(TAG, "stage=login.sync.begin");
            localProfile.applySnapshot(request("/lan/sync", localProfile.answerChallenge(request("/lan/challenge", new JSONObject()).getString("nonce"))));
            FullLog.d(TAG, "stage=login.sync.done");
        } catch (Exception e) {
            Log.d(TAG, "Profile sync waiting for local server");
            FullLog.d(TAG, "stage=login.sync.waiting error="
                    + e.getClass().getSimpleName() + ": " + e.getMessage());
        }
    }

    /* JADX INFO: Access modifiers changed from: private */
    public static JSONObject request(String str, JSONObject jSONObject) throws Exception {
        long requestStartedAt = System.currentTimeMillis();
        FullLog.d(TAG, "stage=login.http.begin path=" + str
                + " port=3001");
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
                FullLog.d(TAG, "stage=login.http.response path=" + str
                        + " status=" + responseCode
                        + " elapsedMs="
                        + (System.currentTimeMillis() - requestStartedAt));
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
                            th.addSuppressed(th2);
                        }
                    }
                    throw th;
                }
            } catch (Throwable th3) {
                if (outputStream != null) {
                    try {
                        outputStream.close();
                    } catch (Throwable th4) {
                        th3.addSuppressed(th4);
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
