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
import androidx.webkit.WebViewAssetLoader;
import org.json.JSONObject;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;

public class MainActivity extends Activity {
    private static final String LOCAL = "https://appassets.androidplatform.net";
    private static final int FILE_PICKER=41, SAVE_FILE=42;
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    private WebView web;
    private FrameLayout root;
    private ProgressBar progress;
    private LinearLayout offlinePanel;
    private String origin=LOCAL;
    private ValueCallback<Uri[]> uploadCallback;
    private byte[] pendingData;
    private String pendingUrl, pendingMime, pendingName, pendingCookie;
    private WebViewAssetLoader loader;
    private boolean saveBusy;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        root=new FrameLayout(this);root.setBackgroundColor(Color.rgb(250,247,253));setContentView(root);
        // Keep web UI clear of Android status/navigation bars and the keyboard.
        root.setOnApplyWindowInsetsListener((v,insets)->{
            if(Build.VERSION.SDK_INT>=30){android.graphics.Insets bars=insets.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.ime());v.setPadding(bars.left,bars.top,bars.right,bars.bottom);}
            else v.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());
            return insets;
        });
        loader=new WebViewAssetLoader.Builder().addPathHandler("/",new WebViewAssetLoader.AssetsPathHandler(this)).build();
        origin=getPreferences(MODE_PRIVATE).getString("server",LOCAL);
        createWebView();
        openWorkspace();
    }
    private int dp(int value){return Math.round(value*getResources().getDisplayMetrics().density);}
    private void createWebView(){
        web=new WebView(this);web.setBackgroundColor(Color.WHITE);web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        root.addView(web,new FrameLayout.LayoutParams(-1,-1));
        WebSettings settings=web.getSettings();settings.setJavaScriptEnabled(true);settings.setDomStorageEnabled(true);settings.setAllowFileAccess(false);settings.setAllowContentAccess(false);settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);settings.setSupportMultipleWindows(false);settings.setMediaPlaybackRequiresUserGesture(true);settings.setUserAgentString(settings.getUserAgentString()+" UKZAdminAndroid/1.0");
        CookieManager.getInstance().setAcceptCookie(true);CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        progress=new ProgressBar(this,null,android.R.attr.progressBarStyleHorizontal);progress.setMax(100);progress.setProgressTintList(android.content.res.ColorStateList.valueOf(Color.rgb(123,55,170)));root.addView(progress,new FrameLayout.LayoutParams(-1,dp(3),Gravity.TOP));
        web.setWebViewClient(new WebViewClient(){
            @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r){
                Uri uri=r.getUrl();if("appassets.androidplatform.net".equals(uri.getHost())&&"https".equals(uri.getScheme())){
                    String path=uri.getPath();if(path==null||path.equals("/"))uri=Uri.parse(LOCAL+"/index.html");
                    return loader.shouldInterceptRequest(uri);
                }return null;
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r){return navigate(r.getUrl());}
            @Override public void onPageStarted(WebView v,String url,android.graphics.Bitmap icon){progress.setVisibility(View.VISIBLE);}
            @Override public void onPageFinished(WebView v,String url){progress.setVisibility(View.GONE);CookieManager.getInstance().flush();}
            @Override public void onReceivedError(WebView v,WebResourceRequest r,WebResourceError error){if(r.isForMainFrame())showOffline("The CRM server is unavailable. Check the address and connection, or return to the on-device workspace.");}
            @Override public void onReceivedHttpError(WebView v,WebResourceRequest r,WebResourceResponse response){if(r.isForMainFrame()&&response.getStatusCode()>=400)showOffline("The CRM server returned an error. Your local workspace is still available.");}
            @Override public void onReceivedSslError(WebView v,SslErrorHandler handler,android.net.http.SslError error){handler.cancel();showOffline("The server certificate could not be verified. Use a valid HTTPS CRM address.");}
            @Override public boolean onRenderProcessGone(WebView v,RenderProcessGoneDetail detail){root.removeView(v);v.destroy();root.removeView(progress);createWebView();showOffline("The app view was restarted by Android. Saved bills are safe. Reopen your workspace to continue.");return true;}
        });
        web.setWebChromeClient(new WebChromeClient(){
            @Override public void onProgressChanged(WebView view,int value){progress.setProgress(value);}
            @Override public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> callback,FileChooserParams params){
                if(uploadCallback!=null)uploadCallback.onReceiveValue(null);uploadCallback=callback;
                Intent pick=new Intent(Intent.ACTION_OPEN_DOCUMENT);pick.addCategory(Intent.CATEGORY_OPENABLE);
                String accept=String.join(",",params.getAcceptTypes());pick.setType(accept.contains("json")?"application/json":"image/*");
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
    private void openWorkspace(){if(offlinePanel!=null){root.removeView(offlinePanel);offlinePanel=null;}web.setVisibility(View.VISIBLE);web.loadUrl(origin+"/?app="+(origin.equals(LOCAL)?"local":"admin"));}
    private void showOffline(String message){runOnUiThread(()->{
        if(offlinePanel!=null)root.removeView(offlinePanel);progress.setVisibility(View.GONE);web.setVisibility(View.GONE);
        offlinePanel=new LinearLayout(this);offlinePanel.setOrientation(LinearLayout.VERTICAL);offlinePanel.setGravity(Gravity.CENTER);offlinePanel.setPadding(dp(30),dp(40),dp(30),dp(40));offlinePanel.setBackgroundColor(Color.rgb(250,247,253));
        ImageView logo=new ImageView(this);logo.setImageResource(com.uniquekidszone.admin.R.drawable.brand_logo);logo.setScaleType(ImageView.ScaleType.FIT_CENTER);offlinePanel.addView(logo,new LinearLayout.LayoutParams(dp(220),dp(160)));
        TextView heading=new TextView(this);heading.setText("Let’s get you connected");heading.setTextSize(23);heading.setTextColor(Color.rgb(66,35,84));heading.setGravity(Gravity.CENTER);offlinePanel.addView(heading);
        TextView detail=new TextView(this);detail.setText(message);detail.setTextSize(14);detail.setTextColor(Color.rgb(120,100,132));detail.setGravity(Gravity.CENTER);detail.setPadding(0,dp(18),0,dp(22));offlinePanel.addView(detail);
        Button retry=new Button(this);retry.setText("Try again");retry.setOnClickListener(v->openWorkspace());offlinePanel.addView(retry,new LinearLayout.LayoutParams(-1,dp(52)));
        Button settings=new Button(this);settings.setText("Connection settings");settings.setOnClickListener(v->connectionDialog());offlinePanel.addView(settings,new LinearLayout.LayoutParams(-1,dp(52)));
        Button local=new Button(this);local.setText("Use on-device workspace");local.setOnClickListener(v->switchOrigin(LOCAL));offlinePanel.addView(local,new LinearLayout.LayoutParams(-1,dp(52)));
        root.addView(offlinePanel,new FrameLayout.LayoutParams(-1,-1));
    });}
    private String validatedOrigin(String text)throws Exception{
        URI u=new URI(text.trim());String scheme=u.getScheme(),host=u.getHost();
        if(host==null||u.getUserInfo()!=null||u.getRawQuery()!=null||u.getRawFragment()!=null||!(u.getPath()==null||u.getPath().isEmpty()||u.getPath().equals("/")))throw new Exception("Enter the CRM base address only, without a path or login details.");
        if(!"https".equals(scheme)&&!"http".equals(scheme))throw new Exception("Use an HTTPS server address, or HTTP for a local Wi-Fi server.");
        boolean ipv4=host.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}")&&Arrays.stream(host.split("\\.")).allMatch(part->Integer.parseInt(part)<=255);
        boolean local=host.equals("localhost")||host.endsWith(".local")||(ipv4&&(host.startsWith("10.")||host.startsWith("192.168.")||host.startsWith("127.")||host.matches("172\\.(1[6-9]|2[0-9]|3[01])\\..*")));
        if("http".equals(scheme)&&!local)throw new Exception("Internet servers must use HTTPS. HTTP is allowed only on your local network.");
        return new URI(scheme,null,host,u.getPort(),null,null,null).toString();
    }
    private void connectionDialog(){
        LinearLayout content=new LinearLayout(this);content.setOrientation(LinearLayout.VERTICAL);content.setPadding(dp(24),dp(8),dp(24),dp(8));
        TextView copy=new TextView(this);copy.setText("Local records stay on this phone. Connecting a server opens a separate workspace; it does not upload or merge local bills. Export a backup from More first.\n\nUse your existing admin account for a connected server.");copy.setTextSize(13);copy.setPadding(0,0,0,dp(16));content.addView(copy);
        EditText address=new EditText(this);address.setSingleLine(true);address.setInputType(android.text.InputType.TYPE_CLASS_TEXT|android.text.InputType.TYPE_TEXT_VARIATION_URI);address.setHint("https://crm.example.com");if(!origin.equals(LOCAL))address.setText(origin);content.addView(address);
        TextView hint=new TextView(this);hint.setText("Same Wi-Fi example: http://192.168.1.58:3000\nThe Mac and CRM server must stay on.");hint.setTextSize(11);hint.setPadding(0,dp(12),0,0);content.addView(hint);
        AlertDialog dialog=new AlertDialog.Builder(this).setTitle("Server connection").setView(content).setPositiveButton("Check & connect",null).setNeutralButton("Use on-device",(d,w)->switchOrigin(LOCAL)).setNegativeButton("Cancel",null).create();
        dialog.setOnShowListener(ignored->dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
            try{String target=validatedOrigin(address.getText().toString());Button button=dialog.getButton(AlertDialog.BUTTON_POSITIVE);button.setEnabled(false);button.setText("Checking…");worker.execute(()->{
                String error=null;try{HttpURLConnection c=(HttpURLConnection)new URL(target+"/api/mobile/health").openConnection();c.setConnectTimeout(8000);c.setReadTimeout(8000);c.setInstanceFollowRedirects(false);try{if(c.getResponseCode()!=200)throw new IOException();String json=new String(readLimited(c.getInputStream(),16384),StandardCharsets.UTF_8);if(new JSONObject(json).optInt("admin_app_version",0)<1)throw new IOException();}finally{c.disconnect();}}catch(Exception e){error="Could not verify the CRM server. Check its address, Wi-Fi and that the updated CRM is running.";}
                String result=error;runOnUiThread(()->{button.setEnabled(true);button.setText("Check & connect");if(result!=null)address.setError(result);else{dialog.dismiss();switchOrigin(target);}});
            });}catch(Exception e){address.setError(e.getMessage());}
        }));dialog.show();
    }
    private void switchOrigin(String target){
        if(target.equals(origin)){openWorkspace();return;}
        new AlertDialog.Builder(this).setTitle("Switch workspace?").setMessage("Saved local records will remain on this phone. Any unfinished bill on the current screen will be discarded.").setPositiveButton("Switch",(d,w)->{origin=target;getPreferences(MODE_PRIVATE).edit().putString("server",target).apply();web.stopLoading();web.clearHistory();openWorkspace();}).setNegativeButton("Stay here",null).show();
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
                if(url!=null){HttpURLConnection c=(HttpURLConnection)new URL(url).openConnection();c.setInstanceFollowRedirects(false);c.setConnectTimeout(15000);c.setReadTimeout(60000);if(cookie!=null)c.setRequestProperty("Cookie",cookie);c.setRequestProperty("User-Agent","UKZAdminAndroid/1.0");try{if(c.getResponseCode()!=200)throw new IOException("Sign in again and retry the download.");bytes=readLimited(c.getInputStream(),40*1024*1024);if("application/pdf".equals(mime)&&!(bytes.length>4&&new String(bytes,0,4,StandardCharsets.US_ASCII).equals("%PDF")))throw new IOException("Server did not return a PDF.");}finally{c.disconnect();}}
                if(bytes==null)throw new IOException("File was not prepared.");try(OutputStream out=getContentResolver().openOutputStream(destination,"wt")){if(out==null)throw new IOException("Could not open destination.");out.write(bytes);}
                runOnUiThread(()->{resetSave();new AlertDialog.Builder(this).setTitle("File saved").setMessage("Your file is ready.").setPositiveButton("Share",(d,w)->{Intent share=new Intent(Intent.ACTION_SEND);share.setType(mime);share.putExtra(Intent.EXTRA_STREAM,destination);share.setClipData(ClipData.newRawUri("UKZ file",destination));share.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);startActivity(Intent.createChooser(share,"Share file"));}).setNegativeButton("Done",null).show();});
            }catch(Exception e){runOnUiThread(()->{resetSave();toast("Could not save file. Check storage and sign in again if needed.");});}
        });
    }
    @Override public void onBackPressed(){if(offlinePanel!=null){connectionDialog();return;}web.evaluateJavascript("typeof window.ukzBack==='function' ? window.ukzBack() : false",result->{if(!"true".equals(result))new AlertDialog.Builder(this).setTitle("Close UKZ Admin?").setMessage("Saved records are kept. Any unfinished bill will be discarded.").setPositiveButton("Close",(d,w)->finish()).setNegativeButton("Keep working",null).show();});}
    @Override protected void onPause(){super.onPause();CookieManager.getInstance().flush();if(web!=null)web.onPause();}
    @Override protected void onResume(){super.onResume();if(web!=null)web.onResume();}
    @Override protected void onDestroy(){if(uploadCallback!=null)uploadCallback.onReceiveValue(null);if(web!=null){root.removeView(web);web.destroy();}worker.shutdown();super.onDestroy();}
    private void toast(String message){Toast.makeText(this,message,Toast.LENGTH_LONG).show();}
}
