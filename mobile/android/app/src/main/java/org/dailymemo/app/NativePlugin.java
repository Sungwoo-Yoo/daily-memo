package org.dailymemo.app;

import android.app.UiModeManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.lang.ref.WeakReference;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.internal.http.HttpMethod;

/**
 * Daily Memo 휴대폰 기능 (mobile/src/native.js 에서 부른다)
 *  - request: 기기에서 직접 HTTP 요청 (WebDAV 의 PROPFIND/MKCOL 포함, CORS 없음)
 *  - secureGet/Set/Remove: 비밀번호·로그인 토큰을 Android Keystore 키로 암호화해서 저장
 *  - setNightMode: 앱에서 고른 밝기를 시스템에 저장 (첫 화면부터 그 밝기로)
 *  - quickList/quickDone: 위젯 · 공유로 적은 빠른 메모 꺼내기 (QuickInbox)
 */
@CapacitorPlugin(name = "DailyMemoNative")
public class NativePlugin extends Plugin {

    private OkHttpClient client;
    private static WeakReference<NativePlugin> live = new WeakReference<>(null);

    @Override
    public void load() {
        live = new WeakReference<>(this);
        client = new OkHttpClient.Builder()
                .connectTimeout(20, TimeUnit.SECONDS)
                .readTimeout(60, TimeUnit.SECONDS)
                .writeTimeout(60, TimeUnit.SECONDS)
                .followRedirects(true)
                .build();
    }

    // ---------------------------------------------------------------- HTTP
    @PluginMethod
    public void request(final PluginCall call) {
        String url = call.getString("url");
        String method = call.getString("method", "GET").toUpperCase();
        String body64 = call.getString("body");
        JSObject headers = call.getObject("headers", new JSObject());
        if (url == null) {
            call.reject("url 이 없습니다");
            return;
        }
        try {
            Request.Builder rb = new Request.Builder().url(url);
            String contentType = null;
            Iterator<String> keys = headers.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                String v = headers.getString(k);
                if (v == null) continue;
                if (k.equalsIgnoreCase("content-type")) contentType = v;
                rb.header(k, v);
            }
            RequestBody body = null;
            if (body64 != null && HttpMethod.permitsRequestBody(method)) {
                byte[] bytes = Base64.decode(body64, Base64.NO_WRAP);
                body = RequestBody.create(bytes, contentType != null ? MediaType.parse(contentType) : null);
            } else if (HttpMethod.requiresRequestBody(method)) {
                body = RequestBody.create(new byte[0], null);
            }
            rb.method(method, body);
            client.newCall(rb.build()).enqueue(new Callback() {
                @Override
                public void onFailure(Call c, IOException e) {
                    call.reject(e.getMessage() != null ? e.getMessage() : "network error", "NETWORK");
                }

                @Override
                public void onResponse(Call c, Response res) {
                    try {
                        JSObject out = new JSObject();
                        out.put("status", res.code());
                        JSObject h = new JSObject();
                        for (Map.Entry<String, List<String>> e : res.headers().toMultimap().entrySet()) {
                            h.put(e.getKey(), String.join(", ", e.getValue()));
                        }
                        out.put("headers", h);
                        byte[] bytes = res.body() != null ? res.body().bytes() : new byte[0];
                        out.put("body", Base64.encodeToString(bytes, Base64.NO_WRAP));
                        call.resolve(out);
                    } catch (IOException e) {
                        call.reject(e.getMessage(), "NETWORK");
                    } finally {
                        res.close();
                    }
                }
            });
        } catch (Exception e) {
            call.reject(e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    // ---------------------------------------------------------------- 보안 저장소
    private static final String KEY_ALIAS = "daily-memo-secure";
    private static final String PREFS = "daily-memo-secure";

    private SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) return ((KeyStore.SecretKeyEntry) ks.getEntry(KEY_ALIAS, null)).getSecretKey();
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        kg.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return kg.generateKey();
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    @PluginMethod
    public void secureSet(PluginCall call) {
        String k = call.getString("key");
        String v = call.getString("value", "");
        if (k == null) {
            call.reject("key 가 없습니다");
            return;
        }
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, key());
            byte[] iv = c.getIV();
            byte[] ct = c.doFinal(v.getBytes(StandardCharsets.UTF_8));
            byte[] all = ByteBuffer.allocate(1 + iv.length + ct.length).put((byte) iv.length).put(iv).put(ct).array();
            prefs().edit().putString(k, Base64.encodeToString(all, Base64.NO_WRAP)).apply();
            call.resolve();
        } catch (Exception e) {
            call.reject(e.toString());
        }
    }

    @PluginMethod
    public void secureGet(PluginCall call) {
        String k = call.getString("key");
        JSObject out = new JSObject();
        String stored = k == null ? null : prefs().getString(k, null);
        if (stored == null) {
            out.put("value", "");
            call.resolve(out);
            return;
        }
        try {
            byte[] all = Base64.decode(stored, Base64.NO_WRAP);
            int ivLen = all[0];
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, all, 1, ivLen));
            byte[] plain = c.doFinal(all, 1 + ivLen, all.length - 1 - ivLen);
            out.put("value", new String(plain, StandardCharsets.UTF_8));
            call.resolve(out);
        } catch (Exception e) {
            // 키 저장소를 잠깐 못 쓰거나 키가 바뀜(앱 재설치 등) → 없는 것과 구별해서 알린다 (저장된 값을 지우지 않게)
            call.reject("보안 저장소를 읽지 못했어요: " + e);
        }
    }

    @PluginMethod
    public void secureRemove(PluginCall call) {
        String k = call.getString("key");
        if (k != null) prefs().edit().remove(k).apply();
        call.resolve();
    }

    // ---------------------------------------------------------------- 밝기
    // 시스템이 기억해 두었다가 다음에 켤 때 첫 화면(스플래시)에도 쓴다. AUTO 는 휴대폰 설정을 따른다
    @PluginMethod
    public void setNightMode(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            String t = call.getString("theme", "system");
            int mode = "dark".equals(t) ? UiModeManager.MODE_NIGHT_YES
                    : "light".equals(t) ? UiModeManager.MODE_NIGHT_NO
                    : UiModeManager.MODE_NIGHT_AUTO;
            getContext().getSystemService(UiModeManager.class).setApplicationNightMode(mode);
        }
        call.resolve();
    }

    // ---------------------------------------------------------------- 빠른 메모
    // 앱이 뒤에 켜져 있으면 바로 가져가게 알린다 (꺼져 있으면 다음에 켤 때)
    static void quickChanged() {
        NativePlugin p = live.get();
        if (p != null) p.notifyListeners("quick", new JSObject());
    }

    @PluginMethod
    public void quickList(PluginCall call) {
        JSArray items = new JSArray();
        for (JSONObject o : QuickInbox.list(getContext())) items.put(o);
        JSObject out = new JSObject();
        out.put("items", items);
        call.resolve(out);
    }

    @PluginMethod
    public void quickDone(PluginCall call) {
        JSONArray ids = call.getArray("ids", new JSArray());
        for (int i = 0; i < ids.length(); i++) QuickInbox.done(getContext(), ids.optString(i));
        call.resolve();
    }
}
