package org.dailymemo.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.view.View;
import android.widget.FrameLayout;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.File;
import java.io.FileOutputStream;

/** 위젯이 홈 화면에서 그려지는지 (RemoteViews 는 쓸 수 없는 View 가 있으면 여기서 오류가 난다) */
@RunWith(AndroidJUnit4.class)
public class QuickWidgetTest {

    @Test
    public void draws() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            Context c = InstrumentationRegistry.getInstrumentation().getTargetContext();
            float d = c.getResources().getDisplayMetrics().density;
            FrameLayout root = new FrameLayout(c);
            View v = QuickWidget.views(c).apply(c, root);
            root.addView(v);
            int w = Math.round(160 * d), h = Math.round(56 * d);
            root.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY));
            root.layout(0, 0, w, h);
            assertTrue(v.hasOnClickListeners());
            assertEquals(w, v.getWidth());
            Bitmap b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            root.draw(new Canvas(b));
            try (FileOutputStream out = new FileOutputStream(new File(c.getCacheDir(), "widget.png"))) {
                b.compress(Bitmap.CompressFormat.PNG, 100, out);
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        });
    }
}
