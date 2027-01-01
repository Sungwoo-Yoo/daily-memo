package org.dailymemo.app;

import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.RectF;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewTreeObserver;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.window.SplashScreenView;
import androidx.activity.EdgeToEdge;
import androidx.annotation.RequiresApi;
import androidx.appcompat.app.AppCompatDelegate;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import java.util.Locale;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativePlugin.class);
        super.onCreate(savedInstanceState);
        // 웹 화면이 그려지기 전에 흰 화면이 번쩍이지 않게
        getBridge().getWebView().setBackgroundColor(getColor(R.color.launch_bg));
        EdgeToEdge.enable(this);
        keepSplash();
    }

    // 밝기를 "시스템 따라" 로 되돌릴 때: AppCompat 은 앱 전체의 설정을 보고 화면의 밝기를 다시 정하는데, 그 설정이 화면보다 늦게 바뀌면
    // 예전 밝기로 덮어써서 다시 켤 때까지 어두운 채로 남는다 → 시스템이 이 화면에 알려 준 밝기를 그대로 쓴다
    @Override
    public void onConfigurationChanged(Configuration to) {
        final int want = to.uiMode & Configuration.UI_MODE_NIGHT_MASK; // super 가 바꾸기 전에
        super.onConfigurationChanged(to);
        final int got = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        if (got == want || want == Configuration.UI_MODE_NIGHT_UNDEFINED) return;
        final boolean dark = want == Configuration.UI_MODE_NIGHT_YES;
        getDelegate().setLocalNightMode(dark ? AppCompatDelegate.MODE_NIGHT_YES : AppCompatDelegate.MODE_NIGHT_NO);
        // 시험(test/device.cjs)이 읽는다 (10 밝음, 20 어두움)
        Log.i("DMNight", String.format("받음 %x 화면 %x → %x", want, got, getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK));
    }

    // 웹 화면이 그려질 때까지 시스템의 시작 화면을 그대로 둔다 (그 사이 로고가 사라졌다 다시 나타나지 않게).
    // 시스템의 시작 화면이 없으면 (알림에서 켤 때 등) 같은 그림을 덮어 둔다.
    // 웹 화면의 첫 장면(#launch)이 같은 그림을 같은 크기 · 자리에 이어 그리면 치운다. 무슨 일이 있어도 5초 뒤에는 치운다
    private static final String TAG = "DMLaunch"; // 켜는 과정을 기록해 시험(test/launch.cjs)이 읽는다
    private FrameLayout cover;
    private SplashScreenView splash; // 안드로이드 12 이상: 시스템이 넘겨준 시작 화면
    private ImageView image; // 덮어 둔 그림의 로고
    private float[] mark; // 시스템이 그린 로고: 아이콘 안에서의 가운데 x, y (px), 288dp 그림에 견준 크기
    private boolean handedOver;

    private void keepSplash() {
        final ViewGroup root = findViewById(android.R.id.content);
        cover = new FrameLayout(this);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            cover.setBackgroundColor(getColor(R.color.launch_bg));
            image = new ImageView(this);
            image.setImageResource(R.drawable.launch_mark);
            cover.addView(image, new FrameLayout.LayoutParams(markSize(), markSize(), Gravity.CENTER));
            keepCentered();
            takeSplash();
        } else {
            cover.setBackgroundResource(R.drawable.splash);
        }
        root.addView(cover, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        final WebView web = getBridge().getWebView();
        final WebView.VisualStateCallback drawn = new WebView.VisualStateCallback() {
            @Override
            public void onComplete(long requestId) {
                if (requestId == 1) handOver(web, null);
            }
        };
        getBridge().addWebViewListener(new WebViewListener() {
            private boolean asked;

            private void ask(WebView webView) {
                if (asked) return;
                asked = true;
                webView.postVisualStateCallback(1, drawn);
            }

            @Override
            public void onPageCommitVisible(WebView webView, String url) {
                ask(webView);
            }

            @Override
            public void onPageLoaded(WebView webView) {
                ask(webView);
            }
        });
        cover.postDelayed(() -> finishSplash(web), 5000);
    }

    // 시스템은 로고를 화면 전체의 가운데에 그리는데, 앱 안으로 넘어오면 상태 표시줄 · 하단 막대의 여백(Capacitor SystemBars)만큼
    // 가운데가 밀려 로고가 튄다 → 그리기 직전마다 화면 전체의 가운데로 맞춘다
    @RequiresApi(Build.VERSION_CODES.S)
    private void keepCentered() {
        final ViewGroup decor = (ViewGroup) getWindow().getDecorView();
        decor.getViewTreeObserver().addOnPreDrawListener(new ViewTreeObserver.OnPreDrawListener() {
            @Override
            public boolean onPreDraw() {
                if (handedOver) {
                    decor.getViewTreeObserver().removeOnPreDrawListener(this);
                    return true;
                }
                for (int i = 0; i < decor.getChildCount(); i++) {
                    if (decor.getChildAt(i) instanceof SplashScreenView) center(decor, ((SplashScreenView) decor.getChildAt(i)).getIconView());
                }
                center(decor, image);
                return true;
            }
        });
    }

    private static void center(View decor, View v) {
        if (v == null || v.getWidth() == 0) return;
        final int[] at = new int[2];
        v.getLocationInWindow(at);
        final float x = (decor.getWidth() - v.getWidth()) / 2f - at[0], y = (decor.getHeight() - v.getHeight()) / 2f - at[1];
        if (Math.abs(x) >= 1) v.setTranslationX(v.getTranslationX() + x);
        if (Math.abs(y) >= 1) v.setTranslationY(v.getTranslationY() + y);
    }

    // 안드로이드 12 이상이 권하는 로고 그림의 크기
    private int markSize() {
        return Math.round(288 * getResources().getDisplayMetrics().density);
    }

    // 시스템의 시작 화면을 넘겨받아, 로고가 실제로 어떤 크기로 어디에 있는지 잰다 (삼성 One UI 4 는 절반 크기로 그린다)
    @RequiresApi(Build.VERSION_CODES.S)
    private void takeSplash() {
        getSplashScreen().setOnExitAnimationListener((view) -> {
            if (handedOver) {
                view.remove();
                return;
            }
            splash = view;
            final View icon = view.getIconView();
            Log.i(TAG, "시스템 시작 화면 " + view.getWidth() + "x" + view.getHeight() + " 아이콘 " + (icon == null ? "없음" : icon.getWidth() + "x" + icon.getHeight()));
            if (icon == null || icon.getWidth() == 0 || icon.getHeight() == 0) return;
            try {
                final int size = markSize();
                final Drawable ours = getDrawable(R.drawable.launch_mark);
                ours.setBounds(0, 0, size, size);
                final RectF a = inked(size, size, ours::draw);
                final RectF b = inked(icon.getWidth(), icon.getHeight(), icon::draw);
                if (a == null || b == null) return;
                float scale = b.height() / a.height();
                if (Math.abs(scale - 1) < 0.03f) scale = 1; // 그림을 옮기며 생긴 오차
                mark = new float[] {
                    b.centerX() - (a.centerX() - size / 2f) * scale,
                    b.centerY() - (a.centerY() - size / 2f) * scale,
                    scale,
                };
                Log.i(TAG, "로고 " + mark[0] + "," + mark[1] + " 크기 " + scale);
            } catch (RuntimeException e) {
                mark = null; // 못 재면 정해진 크기로 이어 그린다
            }
        });
    }

    private interface Painter {
        void draw(Canvas canvas);
    }

    // 그림에서 칠해진 부분의 네모
    private static RectF inked(int w, int h, Painter painter) {
        final Bitmap bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        painter.draw(new Canvas(bitmap));
        final int[] px = new int[w * h];
        bitmap.getPixels(px, 0, w, 0, 0, w, h);
        bitmap.recycle();
        int l = w, t = h, r = -1, b = -1;
        for (int i = 0; i < px.length; i++) {
            if ((px[i] >>> 24) < 128) continue;
            final int x = i % w, y = i / w;
            if (x < l) l = x;
            if (x > r) r = x;
            if (y < t) t = y;
            b = y;
        }
        return r < 0 ? null : new RectF(l, t, r + 1, b + 1);
    }

    // 지금 보이는 로고와 같은 크기 · 자리에 그리게 하는 코드 (mobile.css 의 .launch-at)
    private String place(WebView web) {
        final int[] at = new int[2];
        web.getLocationOnScreen(at);
        final String view = "/*" + at[0] + "," + at[1] + "," + web.getWidth() + "," + web.getHeight() + "*/";
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return view;
        final boolean measured = splash != null && mark != null && splash.getIconView() != null;
        final float[] m = measured ? mark : new float[] { image.getWidth() / 2f, image.getHeight() / 2f, 1 };
        final int[] c = new int[2];
        (measured ? splash.getIconView() : image).getLocationOnScreen(c);
        final float d = getResources().getDisplayMetrics().density;
        return view + String.format(
            Locale.US,
            "(e=>{const s=e.style;s.setProperty('--launch-x','%.2fpx');s.setProperty('--launch-y','%.2fpx');s.setProperty('--launch-size','%.2fpx');e.classList.add('launch-at')})(document.documentElement)",
            (c[0] + m[0] - at[0]) / d, (c[1] + m[1] - at[1]) / d, 130 * m[2]
        );
    }

    // 웹 화면이 같은 자리에 다 그렸고, 그동안 화면의 크기 · 자리도 바뀌지 않았으면 (막 켤 때는 여백이 늦게 정해진다) 넘긴다
    private void handOver(WebView web, String placed) {
        if (handedOver) return;
        final String now = place(web);
        Log.i(TAG, (now.equals(placed) ? "넘김 " : "자리 ") + now.replaceAll("\\(e=>.*?'--launch-x'", "x"));
        if (now.equals(placed)) {
            finishSplash(web);
            return;
        }
        web.evaluateJavascript(now, (r) ->
            web.postVisualStateCallback(2, new WebView.VisualStateCallback() {
                @Override
                public void onComplete(long requestId) {
                    web.postDelayed(() -> handOver(web, now), 100);
                }
            })
        );
    }

    // 치우는 순간부터 글줄이 써지게 알린다 (덮인 동안 다 써져 버리지 않게, mobile/src/launch.js)
    private void finishSplash(WebView web) {
        if (handedOver) return;
        handedOver = true;
        if (cover.getParent() != null) ((ViewGroup) cover.getParent()).removeView(cover);
        if (splash != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) splash.remove();
        splash = null;
        web.evaluateJavascript("document.documentElement.classList.remove('launch-hold')", null);
    }
}
