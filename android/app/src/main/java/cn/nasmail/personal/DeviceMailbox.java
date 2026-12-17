package cn.nasmail.personal;

import android.app.AlertDialog;
import android.text.InputType;
import android.util.Base64;
import android.widget.EditText;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayInputStream;
import java.util.Properties;
import java.util.Date;
import java.io.InputStream;
import java.nio.charset.Charset;
import javax.mail.internet.ContentType;
import javax.mail.internet.MimeUtility;
import javax.mail.*;
import javax.mail.internet.InternetAddress;
import javax.mail.internet.MimeMessage;

@CapacitorPlugin(name="DeviceMailbox")
public class DeviceMailbox extends Plugin {
    @PluginMethod
    public void energy(PluginCall call) {
        android.os.BatteryManager battery = (android.os.BatteryManager) getContext().getSystemService(android.content.Context.BATTERY_SERVICE);
        long value = battery.getLongProperty(android.os.BatteryManager.BATTERY_PROPERTY_ENERGY_COUNTER);
        JSObject result = new JSObject();
        if (value > 0) result.put("nwh",value);
        call.resolve(result);
    }

    @PluginMethod
    public void connect(PluginCall call) {
        final long expires = android.os.SystemClock.elapsedRealtime()+45000;
        final boolean send = call.getBoolean("send", false);
        final String host = call.getString("host", "");
        final String address = call.getString("address", "");
        final int port = call.getInt("port", 0);
        if (!host.matches("[A-Za-z0-9._-]+") || port < 1 || port > 65535) {
            call.reject("请检查邮箱服务器设置");
            return;
        }
        getActivity().runOnUiThread(() -> {
            EditText field = new EditText(getActivity());
            field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
            field.setHint("邮箱授权码（仅本次使用）");
            new AlertDialog.Builder(getActivity())
                .setTitle(send ? "通过本机发送" : "从本机读取最近来信")
                .setMessage(address+"\n"+host+":"+port+" · TLS")
                .setView(field)
                .setCancelable(false)
                .setNegativeButton("取消", (d,w) -> call.resolve(new JSObject().put("outcome","failed")))
                .setPositiveButton(send ? "确认发送" : "读取", (d,w) -> {
                    String password = field.getText().toString();
                    field.setText("");
                    new Thread(() -> perform(call,send,host,port,address,password,expires)).start();
                }).show();
        });
    }

    // Fetch only inline text, never an attachment. Use a single bounded buffer per message.
    static String preview(Part part, int depth, int[] remaining) throws Exception {
        if (depth > 6 || --remaining[0]<0 || Part.ATTACHMENT.equalsIgnoreCase(part.getDisposition())
                || part.getFileName()!=null) return "";
        if(part.isMimeType("multipart/*")){
            Multipart parts=(Multipart)part.getContent();
            for(int i=0;i<parts.getCount() && remaining[0]>0;i++){
                String body=preview(parts.getBodyPart(i),depth+1,remaining);
                if(!body.trim().isEmpty())return body;
            }
        } else if(part.isMimeType("text/plain") || part.isMimeType("text/html")){
            String charset=new ContentType(part.getContentType()).getParameter("charset");
            Charset encoding=Charset.forName(charset==null?"UTF-8":MimeUtility.javaCharset(charset));
            byte[] buf=new byte[32768];
            int len=0,n;
            try(InputStream stream=part.getInputStream()){
                while(len<buf.length && (n=stream.read(buf,len,buf.length-len))>0)len+=n;
            }
            String text=new String(buf,0,len,encoding);
            if(part.isMimeType("text/html")){
                text=android.text.Html.fromHtml(text).toString();
            }
            return text.trim()+(len==buf.length?"…（已截取）":"");
        }
        return "";
    }

    private void perform(PluginCall call, boolean send, String host, int port, String address, String password, long expires) {
        String protocol = !send ? "imaps" : port == 465 ? "smtps" : "smtp";
        Properties config = new Properties();
        String key = "mail."+protocol+".";
        config.put(key+"ssl.checkserveridentity","true");
        config.put(key+"connectiontimeout","12000");
        config.put(key+"timeout","20000");
        config.put(key+"writetimeout","20000");
        if (protocol.equals("smtp")) {
            config.put(key+"starttls.enable","true");
            config.put(key+"starttls.required","true");
        }
        Session session = Session.getInstance(config);
        String outcome = "failed";
        JSObject result = new JSObject();
        try {
            if (send) {
                try (Transport transport = session.getTransport(protocol)) {
                    byte[] content = Base64.decode(call.getString("mime"),Base64.DEFAULT);
                    MimeMessage message = new MimeMessage(session,new ByteArrayInputStream(content));
                    JSArray people = call.getArray("people");
                    Address[] targets = new Address[people.length()];
                    for (int i=0;i<targets.length;i++) targets[i]=new InternetAddress(people.getString(i),true);
                    transport.connect(host,port,address,password);
                    long deadline=call.getLong("offlineUntil",0L);
                    if (deadline>0 && System.currentTimeMillis()>=deadline) throw new MessagingException("reservation expired");
                    if (android.os.SystemClock.elapsedRealtime()>expires) throw new MessagingException("expired");
                    outcome="unknown";
                    transport.sendMessage(message,targets);
                    outcome="accepted";
                }
            } else {
                try (Store store = session.getStore(protocol)) {
                    store.connect(host,port,address,password);
                    Folder inbox = store.getFolder("INBOX");
                    inbox.open(Folder.READ_ONLY);
                    JSArray rows = new JSArray();
                    int last=inbox.getMessageCount();
                    if (last>0) {
                        Message[] mail=inbox.getMessages(Math.max(1,last-19),last);
                        FetchProfile fp=new FetchProfile();
                        fp.add(FetchProfile.Item.ENVELOPE);
                        fp.add(FetchProfile.Item.CONTENT_INFO);
                        fp.add(UIDFolder.FetchProfileItem.UID);
                        inbox.fetch(mail,fp);
                        for (int i=mail.length-1;i>=0;i--) {
                            Message m=mail[i];
                            JSObject x=new JSObject();
                            x.put("subject",m.getSubject()==null?"无主题":m.getSubject());
                            x.put("from",m.getFrom()==null?"":InternetAddress.toString(m.getFrom()));
                            Date date=m.getReceivedDate();
                            if(date!=null)x.put("date",date.getTime());
                            String[] ids=m.getHeader("Message-ID");
                            if(ids!=null&&ids.length>0)x.put("messageId",ids[0]);
                            if(inbox instanceof UIDFolder)x.put("uid",((UIDFolder)inbox).getUID(m));
                            if(i>=last-5){
                                try{x.put("preview",preview(m,0,new int[]{20}));}
                                catch(Exception unavailable){x.put("unavailable",true);}
                            }
                            rows.put(x);
                        }
                    }
                    result.put("items",rows);
                    inbox.close(false);
                    outcome="read";
                }
            }
        } catch (Exception ignored) {
            // Keep the result ambiguous after entering the SMTP transaction.
        }
        result.put("outcome",outcome);
        call.resolve(result);
    }
}
