package org.dailymemo.app;

import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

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

    // 웹 화면이 그려질 때까지 시스템의 시작 화면과 같은 그림을 덮어 둔다 (그 사이 로고가 사라졌다 다시 나타나지 않게).
    // 웹 화면의 첫 장면(#launch)이 같은 그림을 이어 그리므로, 준비되면 그냥 치운다. 무슨 일이 있어도 5초 뒤에는 치운다
    private void keepSplash() {
        final ViewGroup root = findViewById(android.R.id.content);
        final FrameLayout cover = new FrameLayout(this);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            cover.setBackgroundColor(getColor(R.color.launch_bg));
            ImageView mark = new ImageView(this);
            mark.setImageResource(R.drawable.launch_mark);
            int size = Math.round(288 * getResources().getDisplayMetrics().density); // 시스템이 보여 주는 크기
            cover.addView(mark, new FrameLayout.LayoutParams(size, size, Gravity.CENTER));
        } else {
            cover.setBackgroundResource(R.drawable.splash);
        }
        root.addView(cover, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        final Runnable remove = () -> root.removeView(cover);
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageLoaded(WebView webView) {
                webView.postVisualStateCallback(1, new WebView.VisualStateCallback() {
                    @Override
                    public void onComplete(long requestId) {
                        cover.postDelayed(remove, 50);
                    }
                });
            }
        });
        cover.postDelayed(remove, 5000);
    }
}
