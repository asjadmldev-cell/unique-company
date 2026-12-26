package com.uniquekidszone.admin;

import android.app.*;
import android.content.*;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.*;
import android.print.*;
import android.view.*;
import android.webkit.*;
import android.webkit.CookieManager;
import android.widget.*;
import org.json.JSONObject;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;

public class MainActivity extends Activity {
    private static final String LIVE = "https://unique-company.vercel.app";
    private static final int FILE_PICKER=41, SAVE_FILE=42;
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    private WebView web;
    private FrameLayout root;
    private ProgressBar progress;
    private LinearLayout offlinePanel;
    private final String origin=LIVE;
    private LinearLayout launchPanel;
    private ValueCallback<Uri[]> uploadCallback;
    private byte[] pendingData;
    private String pendingUrl, pendingMime, pendingName, pendingCookie;
    private boolean saveBusy;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        root=new FrameLayout(this);root.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,new int[]{Color.rgb(105,0,141),Color.WHITE}));setContentView(root);
        // Keep web UI clear of Android status/navigation bars and the keyboard.
        root.setOnApplyWindowInsetsListener((v,insets)->{
            if(Build.VERSION.SDK_INT>=30){android.graphics.Insets bars=insets.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.ime());v.setPadding(bars.left,bars.top,bars.right,bars.bottom);}
            else v.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());
            return insets;
        });
        createWebView();
        openWorkspace();
    }
    private int dp(int value){return Math.round(value*getResources().getDisplayMetrics().density);}
    private void createWebView(){
        web=new WebView(this);web.setBackgroundColor(Color.WHITE);web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        root.addView(web,new FrameLayout.LayoutParams(-1,-1));
        WebSettings settings=web.getSettings();settings.setJavaScriptEnabled(true);settings.setDomStorageEnabled(true);settings.setAllowFileAccess(false);settings.setAllowContentAccess(false);settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);settings.setSupportMultipleWindows(false);settings.setMediaPlaybackRequiresUserGesture(true);settings.setUserAgentString(settings.getUserAgentString()+" UKZAdminAndroid/"+BuildConfig.VERSION_NAME);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setSupportZoom(true);settings.setBuiltInZoomControls(true);settings.setDisplayZoomControls(false);settings.setUseWideViewPort(true);settings.setLoadWithOverviewMode(true);
        CookieManager.getInstance().setAcceptCookie(true);CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        progress=new ProgressBar(this,null,android.R.attr.progressBarStyleHorizontal);progress.setMax(100);progress.setProgressTintList(android.content.res.ColorStateList.valueOf(Color.rgb(123,55,170)));root.addView(progress,new FrameLayout.LayoutParams(-1,dp(3),Gravity.TOP));
        web.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r){return navigate(r.getUrl());}
            @Override public void onPageStarted(WebView v,String url,android.graphics.Bitmap icon){progress.setVisibility(View.VISIBLE);}
            @Override public void onPageFinished(WebView v,String url){progress.setVisibility(View.GONE);hideLaunch();CookieManager.getInstance().flush();}
            @Override public void onReceivedError(WebView v,WebResourceRequest r,WebResourceError error){if(r.isForMainFrame())showOffline("Connect to the internet to open your store. Your saved bills and products are kept safely on your website.");}
            @Override public void onReceivedHttpError(WebView v,WebResourceRequest r,WebResourceResponse response){if(r.isForMainFrame()&&response.getStatusCode()>=400)showOffline("Your store is temporarily unavailable. Please try again in a moment.");}
            @Override public void onReceivedSslError(WebView v,SslErrorHandler handler,android.net.http.SslError error){handler.cancel();showOffline("The secure connection could not be verified. Please check your connection and try again.");}
            @Override public boolean onRenderProcessGone(WebView v,RenderProcessGoneDetail detail){root.removeView(v);v.destroy();root.removeView(progress);createWebView();showOffline("The app view was restarted by Android. Saved bills are safe. Reopen your workspace to continue.");return true;}
        });
        web.setWebChromeClient(new WebChromeClient(){
            @Override public void onProgressChanged(WebView view,int value){progress.setProgress(value);}
            @Override public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> callback,FileChooserParams params){
                if(uploadCallback!=null)uploadCallback.onReceiveValue(null);uploadCallback=callback;
                Intent pick=new Intent(Intent.ACTION_OPEN_DOCUMENT);pick.addCategory(Intent.CATEGORY_OPENABLE);
                String accept=String.join(",",params.getAcceptTypes()).toLowerCase(Locale.ROOT);
                pick.setType(accept.contains("json")?"application/json":accept.contains("image")?"image/*":"*/*");
                if(accept.contains("xlsx")||accept.contains(".xls")||accept.contains(".csv"))pick.putExtra(Intent.EXTRA_MIME_TYPES,new String[]{"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","application/vnd.ms-excel","text/csv"});
                try{startActivityForResult(pick,FILE_PICKER);}catch(ActivityNotFoundException e){callback.onReceiveValue(null);uploadCallback=null;toast("No file picker is installed.");}return true;
            }
            @Override public boolean onJsAlert(WebView v,String url,String message,JsResult result){new AlertDialog.Builder(MainActivity.this).setMessage(message).setPositiveButton("OK",(d,w)->result.confirm()).setOnCancelListener(d->result.cancel()).show();return true;}
            @Override public boolean onJsConfirm(WebView v,String url,String message,JsResult result){new AlertDialog.Builder(MainActivity.this).setMessage(message).setPositiveButton("Continue",(d,w)->result.confirm()).setNegativeButton("Cancel",(d,w)->result.cancel()).setOnCancelListener(d->result.cancel()).show();return true;}
            @Override public boolean onJsPrompt(WebView v,String url,String message,String data,JsPromptResult result){
                if(!"UKZ_SAVE_FILE".equals(message)||!sameOrigin(url)||!sameOrigin(web.getUrl())){result.cancel();return true;}
                try{
                    if(data==null||data.length()>110*1024*1024)throw new Exception("File is too large.");JSONObject file=new JSONObject(data);String mime=file.getString("mime");
                    if(!Arrays.asList("image/png","application/json","text/csv").contains(mime))throw new Exception("Unsupported file type.");
                    String encoded=file.getString("data");int comma=encoded.indexOf(',');if(!encoded.startsWith("data:")||comma<0||!encoded.substring(0,comma).contains(";base64"))throw new Exception("Invalid file.");
                    byte[] bytes=android.util.Base64.decode(encoded.substring(comma+1),android.util.Base64.DEFAULT);
                    if(beginSave(file.getString("filename"),mime,bytes,null))result.confirm("accepted");else result.cancel();
                }catch(Exception e){toast("Unable to save this file.");result.cancel();}return true;
            }
        });
        web.setDownloadListener((url,userAgent,disposition,mime,length)->{
            if(!sameOrigin(url)){toast("Download blocked: unexpected server.");return;}
            String filename=URLUtil.guessFileName(url,disposition,mime);beginSave(filename,mime==null?"application/octet-stream":mime,null,url);
        });
    }
    private boolean sameOrigin(String value){try{URI u=new URI(value),o=new URI(origin);return Objects.equals(u.getScheme(),o.getScheme())&&Objects.equals(u.getHost(),o.getHost())&&effectivePort(u)==effectivePort(o)&&u.getUserInfo()==null;}catch(Exception e){return false;}}
    private int effectivePort(URI u){return u.getPort()!=-1?u.getPort():"https".equals(u.getScheme())?443:80;}
    private boolean navigate(Uri uri){
        if("ukzadmin".equals(uri.getScheme())){
            if(!sameOrigin(web.getUrl()))return true;
            if("connection".equals(uri.getHost()))connectionDialog();
            if("print".equals(uri.getHost()))printReceipt();
            return true;
        }
        if(sameOrigin(uri.toString())){
            if(uri.getPath()!=null&&uri.getPath().matches("/api/(mobile/)?crm/invoices/\\d+/pdf")){beginSave("UKZ-receipt-"+uri.getPath().replaceAll("\\D","")+".pdf","application/pdf",null,uri.toString());return true;}
            return false;
        }
        if(Arrays.asList("https","http","tel","mailto","whatsapp").contains(uri.getScheme())){
            try{startActivity(new Intent(Intent.ACTION_VIEW,uri).addCategory(Intent.CATEGORY_BROWSABLE));}catch(ActivityNotFoundException e){toast("Install an app that can open this link.");}
        }else toast("This type of link is not supported.");
        return true;
    }
    private void openWorkspace(){if(offlinePanel!=null){root.removeView(offlinePanel);offlinePanel=null;}web.setVisibility(View.VISIBLE);showLaunch();web.loadUrl(origin+"/?app=admin");}
    private void showOffline(String message){runOnUiThread(()->{
        hideLaunch();if(offlinePanel!=null)root.removeView(offlinePanel);progress.setVisibility(View.GONE);web.setVisibility(View.GONE);
        offlinePanel=new LinearLayout(this);offlinePanel.setOrientation(LinearLayout.VERTICAL);offlinePanel.setGravity(Gravity.CENTER);offlinePanel.setPadding(dp(30),dp(40),dp(30),dp(40));offlinePanel.setBackgroundColor(Color.rgb(250,247,253));
        ImageView logo=new ImageView(this);logo.setImageResource(com.uniquekidszone.admin.R.drawable.brand_logo);logo.setScaleType(ImageView.ScaleType.FIT_CENTER);offlinePanel.addView(logo,new LinearLayout.LayoutParams(dp(220),dp(160)));
        TextView heading=new TextView(this);heading.setText("Let’s get you connected");heading.setTextSize(23);heading.setTextColor(Color.rgb(66,35,84));heading.setGravity(Gravity.CENTER);offlinePanel.addView(heading);
        TextView detail=new TextView(this);detail.setText(message);detail.setTextSize(14);detail.setTextColor(Color.rgb(120,100,132));detail.setGravity(Gravity.CENTER);detail.setPadding(0,dp(18),0,dp(22));offlinePanel.addView(detail);
        Button retry=new Button(this);retry.setText("Try again");retry.setOnClickListener(v->openWorkspace());offlinePanel.addView(retry,new LinearLayout.LayoutParams(-1,dp(52)));
        root.addView(offlinePanel,new FrameLayout.LayoutParams(-1,-1));
    });}
    private void showLaunch(){
        hideLaunch();launchPanel=new LinearLayout(this);launchPanel.setOrientation(LinearLayout.VERTICAL);launchPanel.setGravity(Gravity.CENTER);launchPanel.setBackground(new GradientDrawable(GradientDrawable.Orientation.TL_BR,new int[]{Color.rgb(74,0,101),Color.rgb(143,0,178),Color.rgb(83,0,116)}));
        ImageView logo=new ImageView(this);logo.setImageResource(R.drawable.brand_logo);logo.setScaleType(ImageView.ScaleType.FIT_CENTER);launchPanel.addView(logo,new LinearLayout.LayoutParams(dp(260),dp(190)));
        TextView label=new TextView(this);label.setText("Unique Kids Zone");label.setTextSize(24);label.setTextColor(Color.WHITE);launchPanel.addView(label);
        TextView detail=new TextView(this);detail.setText("Your store. A little more joy.");detail.setTextSize(14);detail.setTextColor(Color.rgb(243,218,252));detail.setPadding(0,dp(14),0,0);launchPanel.addView(detail);
        ProgressBar spinner=new ProgressBar(this);spinner.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(Color.WHITE));LinearLayout.LayoutParams spinLayout=new LinearLayout.LayoutParams(dp(28),dp(28));spinLayout.topMargin=dp(30);launchPanel.addView(spinner,spinLayout);
        root.addView(launchPanel,new FrameLayout.LayoutParams(-1,-1));
    }
    private void hideLaunch(){if(launchPanel!=null){root.removeView(launchPanel);launchPanel=null;}}
    private void connectionDialog(){
        new AlertDialog.Builder(this).setTitle("Unique Kids Zone").setMessage("Connected to unique-company.vercel.app"+"\n\nUse the same account as your website. Bills, customers, stock and account changes are shared across your devices. Internet is required.\n\nVersion "+BuildConfig.VERSION_NAME)
        .setPositiveButton("Refresh app",(d,w)->web.evaluateJavascript("typeof window.ukzRefresh==='function' && window.ukzRefresh()",null)).setNegativeButton("Done",null).show();
    }
    private void printReceipt(){
        web.evaluateJavascript("!!document.querySelector('.retail-receipt')",result->{if(!"true".equals(result)){toast("Open a receipt before printing.");return;}
            PrintManager manager=(PrintManager)getSystemService(PRINT_SERVICE);
            try{manager.print("Unique Kids Zone Receipt",web.createPrintDocumentAdapter("Unique Kids Zone Receipt"),new PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).setColorMode(PrintAttributes.COLOR_MODE_COLOR).build());}catch(Exception e){toast("Printing is unavailable on this device.");}
        });
    }
    private boolean beginSave(String name,String mime,byte[] bytes,String url){
        if(saveBusy){toast("Finish the current save first.");return false;}
        if(url!=null&&!sameOrigin(url)){toast("Unexpected download address.");return false;}
        pendingName=name.replaceAll("[^a-zA-Z0-9._-]","_");if(pendingName.length()>120)pendingName=pendingName.substring(0,120);
        pendingMime=mime;pendingData=bytes;pendingUrl=url;pendingCookie=url==null?null:CookieManager.getInstance().getCookie(url);saveBusy=true;
        Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT);intent.addCategory(Intent.CATEGORY_OPENABLE);intent.setType(mime);intent.putExtra(Intent.EXTRA_TITLE,pendingName);
        try{startActivityForResult(intent,SAVE_FILE);return true;}catch(ActivityNotFoundException e){resetSave();toast("No document saving app is installed.");return false;}
    }
    private void resetSave(){saveBusy=false;pendingData=null;pendingUrl=null;pendingCookie=null;}
    private byte[] readLimited(InputStream input,int max)throws IOException{try(InputStream in=input;ByteArrayOutputStream output=new ByteArrayOutputStream()){byte[] buffer=new byte[8192];int length;while((length=in.read(buffer))!=-1){if(output.size()+length>max)throw new IOException("File is too large");output.write(buffer,0,length);}return output.toByteArray();}}
    @Override protected void onActivityResult(int request,int result,Intent data){
        super.onActivityResult(request,result,data);
        if(request==FILE_PICKER&&uploadCallback!=null){uploadCallback.onReceiveValue(result==RESULT_OK&&data!=null&&data.getData()!=null?new Uri[]{data.getData()}:null);uploadCallback=null;return;}
        if(request!=SAVE_FILE)return;
        if(result!=RESULT_OK||data==null||data.getData()==null){resetSave();return;}
        Uri destination=data.getData();byte[] payload=pendingData;String url=pendingUrl,mime=pendingMime,cookie=pendingCookie;
        worker.execute(()->{
            try{
                byte[] bytes=payload;
                if(url!=null){HttpURLConnection c=(HttpURLConnection)new URL(url).openConnection();c.setInstanceFollowRedirects(false);c.setConnectTimeout(15000);c.setReadTimeout(60000);if(cookie!=null)c.setRequestProperty("Cookie",cookie);c.setRequestProperty("User-Agent","UKZAdminAndroid/"+BuildConfig.VERSION_NAME);try{if(c.getResponseCode()!=200)throw new IOException("Sign in again and retry the download.");bytes=readLimited(c.getInputStream(),40*1024*1024);if("application/pdf".equals(mime)&&!(bytes.length>4&&new String(bytes,0,4,StandardCharsets.US_ASCII).equals("%PDF")))throw new IOException("Server did not return a PDF.");}finally{c.disconnect();}}
                if(bytes==null)throw new IOException("File was not prepared.");try(OutputStream out=getContentResolver().openOutputStream(destination,"wt")){if(out==null)throw new IOException("Could not open destination.");out.write(bytes);}
                runOnUiThread(()->{resetSave();new AlertDialog.Builder(this).setTitle("File saved").setMessage("Your file is ready.").setPositiveButton("Share",(d,w)->{Intent share=new Intent(Intent.ACTION_SEND);share.setType(mime);share.putExtra(Intent.EXTRA_STREAM,destination);share.setClipData(ClipData.newRawUri("UKZ file",destination));share.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);startActivity(Intent.createChooser(share,"Share file"));}).setNegativeButton("Done",null).show();});
            }catch(Exception e){runOnUiThread(()->{resetSave();toast("Could not save file. Check storage and sign in again if needed.");});}
        });
    }
    @Override public void onBackPressed(){if(offlinePanel!=null){finish();return;}web.evaluateJavascript("typeof window.ukzBack==='function' ? window.ukzBack() : false",result->{if(!"true".equals(result))new AlertDialog.Builder(this).setTitle("Close Unique Kids Zone?").setMessage("Saved records are kept. Any unfinished bill will be discarded.").setPositiveButton("Close",(d,w)->finish()).setNegativeButton("Keep working",null).show();});}
    @Override protected void onPause(){super.onPause();CookieManager.getInstance().flush();if(web!=null)web.onPause();}
    @Override protected void onResume(){super.onResume();if(web!=null){web.onResume();web.evaluateJavascript("window.dispatchEvent(new Event('ukz:resume'))",null);}}
    @Override protected void onDestroy(){if(uploadCallback!=null)uploadCallback.onReceiveValue(null);if(web!=null){root.removeView(web);web.destroy();}worker.shutdown();super.onDestroy();}
    private void toast(String message){Toast.makeText(this,message,Toast.LENGTH_LONG).show();}
}
