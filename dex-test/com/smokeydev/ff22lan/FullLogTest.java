package com.smokeydev.ff22lan;

/** Desktop tests for FullLog redaction (no Android runtime needed). */
public final class FullLogTest {
    private static int passed = 0, failed = 0;

    public static void main(String[] args) {
        // Key-value secrets, quoted and bare, must never survive.
        check("token bare", FullLog.redact("token=abc123def stage=x"),
                "token=<redacted> stage=x");
        check("accessToken json",
                FullLog.redact("{\"accessToken\":\"s3cr3t-value\",\"errCode\":0}"),
                "{\"accessToken\":\"<redacted>\",\"errCode\":0}");
        check("nonce", FullLog.redact("nonce: xyz789"), "nonce: <redacted>");
        check("match secret env",
                FullLog.redact("MATCH_JWT_SECRET=abcdef0123456789"),
                "MATCH_JWT_SECRET=<redacted>");
        check("password", FullLog.redact("password=hunter2"), "password=<redacted>");
        check("authorization bearer",
                FullLog.redact("Authorization: Bearer abc.def.ghi"),
                "Authorization: <redacted> <redacted>");
        check("bearer alone", FullLog.redact("Bearer abcdef123456"),
                "Bearer <redacted>");
        check("jwt", FullLog.redact("jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signaturepart"),
                "jwt <redacted-jwt>");
        check("lan id",
                FullLog.redact("open lan:123e4567-e89b-12d3-a456-426614174000 done"),
                "open lan:<redacted> done");
        check("long hex token",
                FullLog.redact("value 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef end"),
                "value <redacted-hex> end");
        check("email", FullLog.redact("user someone@example.com ok"),
                "user <redacted-email> ok");
        check("profile privateKey",
                FullLog.redact("{\"privateKey\":\"abc123\",\"payload\":\"xyz\"}"),
                "{\"privateKey\":\"<redacted>\",\"payload\":\"<redacted>\"}");
        // Non-private stage facts must survive untouched.
        check("stage facts kept",
                FullLog.redact("stage=match.bind.verified pid=123 udpPort=10100 formatOk=true files=47"),
                "stage=match.bind.verified pid=123 udpPort=10100 formatOk=true files=47");
        check("null safe", FullLog.redact(null), "");
        check("empty safe", FullLog.redact(""), "");

        System.out.println("FullLogTest: " + passed + " passed, " + failed + " failed");
        if (failed > 0) System.exit(1);
    }

    private static void check(String name, String actual, String expected) {
        if (expected.equals(actual)) {
            passed++;
        } else {
            failed++;
            System.out.println("FAIL " + name + ": expected <" + expected
                    + "> actual <" + actual + ">");
        }
    }
}
