package com.dailymemo.app;

import android.content.Intent;
import android.os.Bundle;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.Window;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;

/**
 * 빠른 메모 입력창: 위젯 · 아이콘 길게 누르기 · 다른 앱의 "공유" 에서 열린다.
 * 앱을 열지 않으므로 잠금(PIN)을 쓰는 사람도 바로 적을 수 있다. 쓰기만 하고 기존 메모는 보여 주지 않는다
 */
public class QuickMemoActivity extends AppCompatActivity {

    private EditText input;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        setContentView(R.layout.quick_memo);
        setFinishOnTouchOutside(false);
        Window w = getWindow();
        w.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT);
        w.setGravity(Gravity.CENTER);

        input = findViewById(R.id.quick_text);
        Button save = findViewById(R.id.quick_save);
        if (saved == null) {
            String shared = sharedText(getIntent());
            if (!shared.isEmpty()) {
                input.setText(shared);
                ((TextView) findViewById(R.id.quick_title)).setText(R.string.quick_title_share);
            }
            input.setSelection(input.length());
        }
        save.setEnabled(!text().isEmpty());
        input.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int a, int b, int c) {}

            @Override
            public void onTextChanged(CharSequence s, int a, int b, int c) {}

            @Override
            public void afterTextChanged(Editable e) {
                save.setEnabled(!text().isEmpty());
            }
        });
        save.setOnClickListener(v -> save());
        findViewById(R.id.quick_cancel).setOnClickListener(v -> cancel());
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                cancel();
            }
        });
        input.requestFocus();
    }

    private String text() {
        return input.getText().toString().trim();
    }

    // 다른 앱에서 공유한 글 (웹 브라우저는 제목과 주소를 따로 준다)
    private static String sharedText(Intent i) {
        if (i == null || !Intent.ACTION_SEND.equals(i.getAction())) return "";
        CharSequence t = i.getCharSequenceExtra(Intent.EXTRA_TEXT);
        CharSequence s = i.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
        String text = t == null ? "" : t.toString().trim();
        String subject = s == null ? "" : s.toString().trim();
        String all = subject.isEmpty() || text.contains(subject) ? text : (subject + "\n" + text).trim();
        return all.length() > QuickInbox.MAX ? all.substring(0, QuickInbox.MAX) : all;
    }

    private void save() {
        String t = text();
        if (t.isEmpty()) return;
        try {
            QuickInbox.add(this, t);
        } catch (Exception e) {
            // 적은 글이 사라지지 않게 창을 닫지 않는다
            Toast.makeText(this, R.string.quick_failed, Toast.LENGTH_LONG).show();
            return;
        }
        Toast.makeText(this, R.string.quick_saved, Toast.LENGTH_SHORT).show();
        NativePlugin.quickChanged();
        finish();
    }

    private void cancel() {
        if (text().isEmpty()) {
            finish();
            return;
        }
        new AlertDialog.Builder(this)
                .setMessage(R.string.quick_discard)
                .setPositiveButton(R.string.quick_discard_yes, (d, n) -> finish())
                .setNegativeButton(R.string.quick_discard_no, null)
                .show();
    }
}
