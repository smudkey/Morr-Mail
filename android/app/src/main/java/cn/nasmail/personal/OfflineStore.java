package cn.nasmail.personal;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.UUID;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name="OfflineStore")
public class OfflineStore extends Plugin {
    private static final String ALIAS="nas-mail-replica-v1";
    // Keep rows small enough for CursorWindow, even with large message bodies.
    private static final int CHUNK=256*1024;
    private static final class Store extends SQLiteOpenHelper {
        Store(Context context){super(context,"offline.db",null,1);}
        public void onCreate(SQLiteDatabase db){
            db.execSQL("CREATE TABLE parts(owner TEXT,version TEXT,n INTEGER,total INTEGER,iv BLOB,body BLOB,PRIMARY KEY(owner,n))");
        }
        public void onUpgrade(SQLiteDatabase db,int before,int after){
            throw new IllegalStateException("Unsupported snapshot version");
        }
    }

    private static KeyStore keys() throws Exception {
        KeyStore ks=KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        return ks;
    }
    private static SecretKey secret(boolean create) throws Exception {
        KeyStore ks=keys();
        if(ks.containsAlias(ALIAS))return (SecretKey)ks.getKey(ALIAS,null);
        if(!create)throw new IllegalStateException("No local key");
        KeyGenerator g=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");
        g.init(new KeyGenParameterSpec.Builder(ALIAS,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build());
        return g.generateKey();
    }
    private static byte[] aad(String owner,String version,int n,int total){
        return (owner+":"+version+":"+n+":"+total).getBytes(StandardCharsets.UTF_8);
    }

    @PluginMethod
    public synchronized void write(PluginCall call){
        String owner=call.getString("owner","");
        String data=call.getString("data","");
        if(!owner.matches("[0-9a-f-]{32,40}")||data.isEmpty()){call.reject("离线快照参数无效");return;}
        try(Store store=new Store(getContext())){
            SQLiteDatabase db=store.getWritableDatabase();
            byte[] raw=data.getBytes(StandardCharsets.UTF_8);
            int total=(raw.length+CHUNK-1)/CHUNK;
            String version=UUID.randomUUID().toString();
            SecretKey key=secret(true);
            db.beginTransaction();
            try{
                db.delete("parts","owner=?",new String[]{owner});
                for(int n=0;n<total;n++){
                    Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
                    cipher.init(Cipher.ENCRYPT_MODE,key);
                    cipher.updateAAD(aad(owner,version,n,total));
                    byte[] body=cipher.doFinal(raw,n*CHUNK,Math.min(CHUNK,raw.length-n*CHUNK));
                    db.execSQL("INSERT INTO parts VALUES(?,?,?,?,?,?)",new Object[]{owner,version,n,total,cipher.getIV(),body});
                }
                db.setTransactionSuccessful();
            }finally{db.endTransaction();}
            call.resolve();
        }catch(Exception e){call.reject("无法保存本机离线资料，请检查设备空间");}
    }

    @PluginMethod
    public synchronized void read(PluginCall call){
        String owner=call.getString("owner","");
        try(Store store=new Store(getContext());
            Cursor rows=store.getReadableDatabase().rawQuery("SELECT version,n,total,iv,body FROM parts WHERE owner=? ORDER BY n",new String[]{owner})){
            SecretKey key=secret(false);
            ByteArrayOutputStream data=new ByteArrayOutputStream();
            int total=rows.getCount();
            if(total==0)throw new IllegalStateException();
            String version=null;
            for(int n=0;n<total;n++){
                if(!rows.moveToNext())throw new IllegalStateException();
                if(n==0)version=rows.getString(0);
                if(!version.equals(rows.getString(0))||rows.getInt(1)!=n||rows.getInt(2)!=total)throw new IllegalStateException();
                Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE,key,new GCMParameterSpec(128,rows.getBlob(3)));
                cipher.updateAAD(aad(owner,version,n,total));
                data.write(cipher.doFinal(rows.getBlob(4)));
            }
            call.resolve(new JSObject().put("data",data.toString("UTF-8")));
        }catch(Exception e){call.reject("无法读取离线资料，已停止同步以保留原队列");}
    }
    @PluginMethod
    public void widget(PluginCall call){
        MailWidget.publish(getContext(),call.getLong("at",0L),call.getInt("unread",0),
            call.getInt("tasks",0),call.getInt("drafts",0),call.getBoolean("hidden",true));
        call.resolve();
    }
    @PluginMethod
    public synchronized void wipe(PluginCall call){
        try(Store store=new Store(getContext())){
            store.getWritableDatabase().delete("parts",null,null);
            keys().deleteEntry(ALIAS);
            MailWidget.publish(getContext(),0,0,0,0,true);
            call.resolve();
        }catch(Exception e){call.reject("未能清除本机离线资料");}
    }
}
