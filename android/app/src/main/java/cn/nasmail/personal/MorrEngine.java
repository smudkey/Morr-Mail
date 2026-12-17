package cn.nasmail.personal;

import android.app.ActivityManager;
import android.content.Context;
import android.content.RestrictionsManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.os.ParcelFileDescriptor;
import com.chaquo.python.PyObject;
import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name="MorrEngine")
public class MorrEngine extends Plugin {
    private static final ExecutorService pool = Executors.newFixedThreadPool(4);
    private static PyObject engine;
    private static synchronized PyObject engine(Context context) {
        if (engine == null) {
            if (!Python.isStarted()) Python.start(new AndroidPlatform(context));
            PyObject module = Python.getInstance().getModule("server.mobile");
            RestrictionsManager policy = (RestrictionsManager) context.getSystemService(Context.RESTRICTIONS_SERVICE);
            String clientId = policy == null ? "" : policy.getApplicationRestrictions().getString("microsoft_client_id", "");
            module.callAttr("boot", new File(context.getFilesDir(), "morr").getAbsolutePath(), new Services(context), clientId);
            engine = module;
        }
        return engine;
    }

    @PluginMethod
    public void request(PluginCall call) {
        Context context = getContext().getApplicationContext();
        pool.execute(() -> {
            try {
                String result = engine(context).callAttr("request", call.getString("method","GET"),
                        call.getString("path",""), call.getString("type",""), call.getString("body","")).toString();
                call.resolve(new JSObject(result));
            } catch (Exception ex) {
                call.reject("本机邮件服务未能处理请求，请重试。");
            }
        });
    }

    public static final class Services {
        private final Context context;
        Services(Context c) {context = c;}
        public double memory() {
            ActivityManager.MemoryInfo info=new ActivityManager.MemoryInfo();
            ((ActivityManager)context.getSystemService(Context.ACTIVITY_SERVICE)).getMemoryInfo(info);
            return 100.0 * (info.totalMem-info.availMem)/Math.max(1L,info.totalMem);
        }
        public byte[] render(byte[] raw, int index) throws IOException {
            File tmp = File.createTempFile("page-", ".pdf", context.getCacheDir());
            try {
                try (FileOutputStream stream = new FileOutputStream(tmp)) {stream.write(raw);}
                try (ParcelFileDescriptor file=ParcelFileDescriptor.open(tmp, ParcelFileDescriptor.MODE_READ_ONLY);
                     PdfRenderer renderer=new PdfRenderer(file);
                     PdfRenderer.Page page=renderer.openPage(index)) {
                    float scale = Math.min(2f,1800f/Math.max(page.getWidth(),page.getHeight()));
                    Bitmap bmp=Bitmap.createBitmap(Math.max(1,Math.round(page.getWidth()*scale)),
                            Math.max(1,Math.round(page.getHeight()*scale)),Bitmap.Config.ARGB_8888);
                    try {
                        bmp.eraseColor(Color.WHITE);
                        page.render(bmp,null,null,PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                        ByteArrayOutputStream bytes=new ByteArrayOutputStream();
                        bmp.compress(Bitmap.CompressFormat.PNG,100,bytes);
                        return bytes.toByteArray();
                    } finally {bmp.recycle();}
                }
            } finally {tmp.delete();}
        }
    }
}
