package cn.nasmail.personal;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override public void onCreate(android.os.Bundle state) {
        registerPlugin(MorrEngine.class);
        registerPlugin(DeviceMailbox.class);
        registerPlugin(OfflineStore.class);
        super.onCreate(state);
    }
}
