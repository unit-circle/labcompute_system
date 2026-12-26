using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Text.RegularExpressions;

namespace LabCompute.Desktop {
    sealed partial class Workspace {
        // The page only receives provider metadata and a key-presence flag.
        static object AiForm(PersonalAi store,AiPreferences p){
            var vendors=Vendor.All.Select(v=>{
                var target=p.Target(v);
                string model;
                return new{id=v.Id,label=v.Label,url=target.Endpoint,official=v.DefaultEndpoint(false),
                    chatUrl=v.DefaultEndpoint(true),chat=target.Chat,hasKey=store.HasKey(target),
                    model=p.Models.TryGetValue(v.Id,out model)?model:v.DefaultModel};
            }).ToArray();
            return new{enabled=p.Enabled,provider=p.Provider,vendors=vendors};
        }
        async Task AiPreferencesMessage(Uri origin,object sender,object msg,string type,string id,Action<object> reply){
            Action<string> fail=error=>reply(new{type="ai-form-result",id=id,error=error});
            var member=await Account(origin);
            if(member==null||member!=Completion.Field(msg,"account") as string||closing||
               origin!=server||frontend==null||view.CoreWebView2!=sender||!view.Visible){fail("session");return;}
            var store=new PersonalAi(storage,origin,member);
            var p=store.Read();
            if(type=="ai-form-read"){
                reply(new{type="ai-form-result",id=id,settings=AiForm(store,p)});return;
            }
            Func<string,string> text=k=>(Completion.Field(msg,k) as string??"").Trim();
            Func<string,bool> flag=k=>Object.Equals(Completion.Field(msg,k),true);
            var vendor=Vendor.Find(text("provider"));
            Uri uri;
            if(vendor==null||!Vendor.ValidEndpoint(text("endpoint"),out uri)){fail("endpoint");return;}
            var v=vendor.At(uri.AbsoluteUri,flag("chat"));
            if(type=="ai-form-key"){
                reply(new{type="ai-form-result",id=id,hasKey=store.HasKey(v)});return;
            }
            string model=text("model"),replacement=text("replacement");
            bool erase=flag("erase"),enabled=flag("enabled")&&!erase;
            if(model.Length==0||model.Length>256||Regex.IsMatch(model,@"[\s\p{C}]")){fail("model");return;}
            if(Regex.IsMatch(replacement,@"[\s\p{C}]")||replacement.Length>8192){fail("key");return;}
            if(type=="ai-form-test"){
                if(erase){fail("key");return;}
                var key=replacement.Length>0?replacement:store.Key(v);
                if(String.IsNullOrEmpty(key)){fail("key");return;}
                using(var cancel=new CancellationTokenSource(TimeSpan.FromSeconds(20))){
                    try{
                        var sample=await Completion.Get(v,model,key,"python","def add(a, b):\n    return ","\n",cancel.Token);
                        if(String.IsNullOrWhiteSpace(sample)){fail("empty");return;}
                        if(await Account(origin)!=member || closing || origin!=server || view.CoreWebView2!=sender || !view.Visible){
                            fail("session");return;
                        }
                        // Confirm transport and parsing only. Do not echo arbitrary provider output into settings.
                        reply(new{type="ai-form-result",id=id,ok=true,characters=sample.Length});
                    }catch(ProviderHttpError ex){reply(new{type="ai-form-result",id=id,error="provider",detail=ex.Describe(flag("english"))});}
                    catch(System.IO.InvalidDataException){fail("invalid");}
                    catch(Exception ex){fail(Completion.IsTlsFailure(ex)?"tls":"request");}
                }
                return;
            }
            if(type!="ai-form-save")return;
            if(enabled&&replacement.Length==0&&String.IsNullOrEmpty(store.Key(v))){fail("key");return;}
            if(v.Id=="openai")p.OpenAiChat=v.Chat;
            p.Endpoints[v.Id]=v.Endpoint;p.Provider=v.Id;p.Enabled=enabled;p.Models[v.Id]=model;
            store.Save(p,v,replacement,erase);
            CancelAi();
            reply(new{type="ai-form-result",id=id,settings=AiForm(store,p)});
            reply(new{type="ai-changed"});
        }
    }
}
