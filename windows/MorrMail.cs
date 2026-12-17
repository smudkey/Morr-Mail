using System;
using System.IO;
using System.Net;
using System.Diagnostics;
using System.Drawing;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyProduct("Morr Mail")]
[assembly: System.Reflection.AssemblyTitle("Morr Mail")]
[assembly: System.Reflection.AssemblyVersion("1.0.0.0")]
[assembly: System.Reflection.AssemblyFileVersion("1.0.0.0")]
[assembly: System.Reflection.AssemblyInformationalVersion("1.0.0")]

internal sealed class MorrMail : Form {
    const string Home = "http://127.0.0.1:18787";
    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
    static readonly string Profile = Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "Morr Mail", "WebView");
    static readonly string AppSession = Guid.NewGuid().ToString("N") + Guid.NewGuid().ToString("N");
    static Process engine;
    static bool verify;
    static int result;
    readonly WebView2 browser = new WebView2();
    readonly string page;
    readonly Label message = new Label();

    MorrMail(string url) {
        page = url;
        Text = "Morr Mail";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(1290,870);
        MinimumSize = new Size(700,500);
        BackColor=Color.FromArgb(244,247,255);
        message.Text = "Morr Mail  ·  正在打开本机邮箱…";
        message.TextAlign=ContentAlignment.MiddleCenter;
        message.Font=new Font("Microsoft YaHei UI",13);
        message.Dock=DockStyle.Fill;
        Controls.Add(message);
        browser.Dock=DockStyle.Fill;
        Controls.Add(browser);
        if(verify) {Opacity=0; ShowInTaskbar=false;}
        Shown+=Open;
    }

    static async Task StartEngine() {
        var info = new ProcessStartInfo(Path.Combine(Root,"MorrEngine","MorrEngine.exe"));
        info.UseShellExecute=false;
        info.WorkingDirectory=Root;
        info.CreateNoWindow=true;
        info.RedirectStandardInput=true;
        info.RedirectStandardOutput=true;
        info.EnvironmentVariables["MORR_SESSION"]=AppSession;
        engine=Process.Start(info);
        Task<string> init=engine.StandardOutput.ReadLineAsync();
        if (await Task.WhenAny(init,Task.Delay(30000))!=init || await init!="BOUND")
            throw new Exception("本机服务未能启动，请检查本机 18787 端口是否被占用。");
        
        for(int i=0;i<80;i++){
            if(engine.HasExited)break;
            try{
                var r=(HttpWebRequest)WebRequest.Create(Home+"/health/ready");
                r.Proxy=null;
                r.Timeout=500;
                using(var response=await r.GetResponseAsync())return;
            }catch(WebException){}
            await Task.Delay(150);
        }
        throw new Exception("本机邮件数据库启动失败。");
    }
    static bool IsHome(Uri uri) { return uri.GetLeftPart(UriPartial.Authority)==Home; }
    static void External(Uri uri) {
        if (uri.Scheme=="https" || uri.Scheme=="http")
            Process.Start(new ProcessStartInfo(uri.AbsoluteUri){ UseShellExecute=true });
    }
    async void Open(object sender,EventArgs args){
        try {
            if(engine==null)await StartEngine();
            var env=await CoreWebView2Environment.CreateAsync(null,Profile);
            await browser.EnsureCoreWebView2Async(env);
            var view=browser.CoreWebView2;
            view.Settings.AreDevToolsEnabled=false;
            view.Settings.IsStatusBarEnabled=false;
            view.AddWebResourceRequestedFilter(Home+"/api/*",CoreWebView2WebResourceContext.All);
            view.WebResourceRequested+=(s,e)=>{
                if(IsHome(new Uri(e.Request.Uri)))e.Request.Headers.SetHeader("X-Morr-App",AppSession);
            };
            view.NavigationStarting+=(s,e)=>{
                Uri url;
                if(Uri.TryCreate(e.Uri,UriKind.Absolute,out url)&&!IsHome(url)){
                    e.Cancel=true;
                    External(url);
                }
            };
            view.NewWindowRequested+=(s,e)=>{
                e.Handled=true;
                Uri url;
                if(!Uri.TryCreate(e.Uri,UriKind.Absolute,out url))return;
                if(IsHome(url))new MorrMail(url.AbsoluteUri).Show(this);
                else External(url);
            };
            view.NavigationCompleted+=async(s,e)=>{
                if(!e.IsSuccess && e.WebErrorStatus==CoreWebView2WebErrorStatus.OperationCanceled)return;
                if(!e.IsSuccess){Fail("无法打开本机工作台。");return;}
                message.Visible=false;
                browser.BringToFront();
                if(verify){
                    for(int i=0;i<60;i++){
                        if(await view.ExecuteScriptAsync("!!document.querySelector('.hubStats') && document.querySelector('.brand')?.textContent.trim()==='Morr Mail'")== "true"){
                            result=0;
                            Close();
                            return;
                        }
                        await Task.Delay(250);
                    }
                    Fail("未能进入工作台");
                }
            };
            view.Navigate(page);
        }catch(Exception ex){Fail(ex.Message);}
    }
    void Fail(string text){
        result=1;
        if(!verify)MessageBox.Show(this,text,"Morr Mail",MessageBoxButtons.OK,MessageBoxIcon.Warning);
        else File.WriteAllText(Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"),"check-error.txt"),text);
        Close();
    }
    [STAThread]
    static int Main(string[] args){
        verify=Array.IndexOf(args,"--verify")>=0;
        result=verify?2:0;
        bool first;
        using(var mutex=new Mutex(true,@"Local\MorrMailClient",out first)){
            if(!first){if(!verify)MessageBox.Show("Morr Mail 已打开。");return 3;}
            try{
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MorrMail(Home+"/"));
            }finally{
                if(engine!=null && !engine.HasExited){
                    engine.StandardInput.Close();
                    engine.WaitForExit(9000);
                }
            }
        }
        return result;
    }
}
