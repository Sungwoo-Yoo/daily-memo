package org.dailymemo.app;

import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewTreeObserver;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    private boolean pageLoaded;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativePlugin.class);
        super.onCreate(savedInstanceState);
        // 웹 화면이 그려지기 전에 흰 화면이 번쩍이지 않게
        getBridge().getWebView().setBackgroundColor(getColor(R.color.launch_bg));
        EdgeToEdge.enable(this);
        keepSplash();
    }

    // 웹 화면을 다 읽을 때까지 첫 장면을 그리지 않는다 → 그동안 시스템의 시작 화면(로고)이 그대로 있다.
    // 웹 화면의 첫 장면(#launch)이 같은 그림을 같은 자리에 그린다. 무슨 일이 있어도 4초 뒤에는 그린다
    private void keepSplash() {
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageLoaded(WebView webView) {
                pageLoaded = true;
            }
        });
        final long until = SystemClock.uptimeMillis() + 4000;
        final View content = findViewById(android.R.id.content);
        content.getViewTreeObserver().addOnPreDrawListener(new ViewTreeObserver.OnPreDrawListener() {
            @Override
            public boolean onPreDraw() {
                if (!pageLoaded && SystemClock.uptimeMillis() < until) return false;
                content.getViewTreeObserver().removeOnPreDrawListener(this);
                return true;
            }
        });
    }
}
