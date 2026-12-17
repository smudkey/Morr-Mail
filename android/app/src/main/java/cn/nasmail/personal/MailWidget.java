package cn.nasmail.personal;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.widget.RemoteViews;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

public class MailWidget extends AppWidgetProvider {
    static void publish(Context context,long at,int unread,int tasks,int drafts,boolean hidden) {
        SharedPreferences.Editor editor=context.getSharedPreferences("widget",Context.MODE_PRIVATE).edit().clear();
        if(at>0){
            editor.putLong("at",at);
            if(!hidden)editor.putInt("unread",unread).putInt("tasks",tasks).putInt("drafts",drafts);
        }
        editor.apply();
        AppWidgetManager manager=AppWidgetManager.getInstance(context);
        render(context,manager,manager.getAppWidgetIds(new ComponentName(context,MailWidget.class)));
    }

    private static void render(Context c,AppWidgetManager manager,int[] ids){
        SharedPreferences data=c.getSharedPreferences("widget",Context.MODE_PRIVATE);
        long at=data.getLong("at",0);
        String time=at>0?"上次同步 "+new SimpleDateFormat("MM-dd HH:mm",Locale.CHINA).format(new Date(at)):"打开应用以同步";
        String counts=data.contains("unread")?"近期未读 "+data.getInt("unread",0)+"  ·  待办 "+data.getInt("tasks",0)+"  ·  草稿 "+data.getInt("drafts",0):"打开 Morr Mail 查看";
        Intent launch=c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        if(launch==null)return;
        PendingIntent open=PendingIntent.getActivity(c,0,launch,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
        RemoteViews view=new RemoteViews(c.getPackageName(),c.getResources().getIdentifier("mail_widget","layout",c.getPackageName()));
        view.setTextViewText(android.R.id.text1,"Morr Mail  ·  "+time);
        view.setTextViewText(android.R.id.text2,counts);
        view.setOnClickPendingIntent(android.R.id.content,open);
        for(int id:ids)manager.updateAppWidget(id,view);
    }

    @Override public void onUpdate(Context c,AppWidgetManager manager,int[] ids){
        render(c,manager,ids);
    }
}
