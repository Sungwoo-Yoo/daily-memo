package org.dailymemo.app;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativePlugin.class);
        super.onCreate(savedInstanceState);
        // 웹 화면이 그려지기 전에 흰 화면이 번쩍이지 않게
        getBridge().getWebView().setBackgroundColor(getColor(R.color.launch_bg));
        EdgeToEdge.enable(this);
    }
}
