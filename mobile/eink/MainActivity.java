package io.github.marcelllee.joyfin.eink;

import android.media.AudioManager;
import android.view.KeyEvent;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int key = event.getKeyCode();
        boolean next = key == KeyEvent.KEYCODE_VOLUME_DOWN;
        if ((!next && key != KeyEvent.KEYCODE_VOLUME_UP) || bridge == null || !hasWindowFocus()) {
            return super.dispatchKeyEvent(event);
        }
        WebView view = bridge.getWebView();
        String url = view == null ? null : view.getUrl();
        if (url == null || !url.contains("#book=") || !view.hasFocus()) {
            return super.dispatchKeyEvent(event);
        }
        if (event.getAction() == KeyEvent.ACTION_UP) return true;
        if (event.getAction() != KeyEvent.ACTION_DOWN) return super.dispatchKeyEvent(event);

        // Only the reader knows if a dialog or editor is active. Never expose a native bridge to EPUBs.
        String direction = next ? "next" : "prev";
        boolean repeat = event.getRepeatCount() > 0;
        String script = "typeof window.joyfinVolumePage === 'function' && " +
            "window.joyfinVolumePage('" + direction + "'," + repeat + ")";
        view.evaluateJavascript(script, result -> {
            if (!"true".equals(result) && hasWindowFocus()) {
                AudioManager audio = getSystemService(AudioManager.class);
                if (audio != null) {
                    audio.adjustSuggestedStreamVolume(next ? AudioManager.ADJUST_LOWER : AudioManager.ADJUST_RAISE,
                        AudioManager.USE_DEFAULT_STREAM_TYPE, AudioManager.FLAG_SHOW_UI);
                }
            }
        });
        return true;
    }
}
