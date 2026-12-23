package com.dailymemo.app;

import android.content.Context;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

/**
 * 위젯 · 바로가기 · 공유로 적은 빠른 메모를 잠깐 넣어 두는 곳 (한 건에 파일 하나).
 * 앱(JS: mobile/src/backend.js 의 takeQuick)이 켜질 때 오늘 메모에 합치고 나서 지운다.
 * 메모 폴더(filesDir)가 아니라 noBackupFilesDir 에 둔다: 앱이 filesDir 전체를 자기 파일로 다루기 때문
 */
final class QuickInbox {
    static final int MAX = 20000;

    private QuickInbox() {}

    private static File dir(Context c) {
        return new File(c.getNoBackupFilesDir(), "quick-inbox");
    }

    static synchronized void add(Context c, String text) throws Exception {
        File d = dir(c);
        if (!d.isDirectory() && !d.mkdirs()) throw new IOException("폴더를 만들지 못했습니다");
        Date now = new Date();
        String id = String.format(Locale.US, "%013d-%s", now.getTime(), UUID.randomUUID().toString().substring(0, 8));
        JSONObject o = new JSONObject();
        o.put("id", id);
        o.put("date", new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(now));
        o.put("time", new SimpleDateFormat("HH:mm", Locale.US).format(now));
        o.put("text", text.length() > MAX ? text.substring(0, MAX) : text);
        // 쓰다 꺼져도 반쪽 파일이 남지 않게: 다른 이름으로 쓰고 나서 이름을 바꾼다
        File tmp = new File(d, id + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(o.toString().getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        }
        if (!tmp.renameTo(new File(d, id + ".json"))) throw new IOException("저장하지 못했습니다");
    }

    static synchronized List<JSONObject> list(Context c) {
        List<JSONObject> out = new ArrayList<>();
        File[] files = dir(c).listFiles((d, n) -> n.endsWith(".json"));
        if (files == null) return out;
        Arrays.sort(files); // 이름이 시각으로 시작하므로 적은 차례
        for (File f : files) {
            try (InputStream in = new FileInputStream(f)) {
                ByteArrayOutputStream b = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n);
                out.add(new JSONObject(new String(b.toByteArray(), StandardCharsets.UTF_8)));
            } catch (Exception ignored) {
                // 읽지 못한 것은 지우지 않고 다음에 다시 본다
            }
        }
        return out;
    }

    static synchronized void done(Context c, String id) {
        if (id == null || !id.matches("[0-9a-f-]+")) return;
        //noinspection ResultOfMethodCallIgnored
        new File(dir(c), id + ".json").delete();
    }
}
