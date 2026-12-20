// Run with npm run test:electron. Uses a hidden window, mocked IPC and isolated userData.
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const repo = path.resolve(__dirname, '../..');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-renderer-test-')));
process.env.CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR = path.join(app.getPath('userData'), 'default-workspace');
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
const provider = id => ({id,name:id,apiKey:'__MASKED__',endpoint:'https://example.invalid/v1',
    models:'same-model',visibleModels:'same-model',allModels:JSON.stringify([{id:'same-model',capabilities:{vision:true}}])});
const settings = {providers:[provider('p1'),provider('p2')],skills:[],mcpServers:[],theme:process.env.CHAT_IN_ONE_TEST_THEME==='dark'?'dark':'light',enableThinking:true};
const sent = [], stopped = [];
async function fetchModels(_, request) {
    await new Promise(resolve=>setTimeout(resolve,request.endpoint.includes('/delayed')?250:70));
    if (request.endpoint.includes('/failed')) return {ok:false,error:'mock metadata failure'};
    const second=request.providerId==='p2';
    return {ok:true,models:[
        {id:'same-model',capabilities:{vision:true},context_length:second?65536:131072,
            architecture:{input_modalities:second?['text']:['text','image']},
            supported_parameters:['temperature','top_p','max_tokens'],
            default_parameters:{temperature:second?0.4:0.7,top_p:second?0.9:1,max_tokens:second?2048:4096},
            top_provider:{max_completion_tokens:second?16384:32768}},
        {id:'kimi-k2.6',supported_parameters:['temperature','top_p','max_tokens'],
            reasoningEfforts:{off:'',low:'low',high:'high'},compat:{thinkingFormat:'deepseek'}},
        {id:'unsupported',supported_parameters:['max_tokens'],default_parameters:null},
        {id:'fixed',parameters:{temperature:{const:1}}}
    ]};
}
for (const [name, handler] of Object.entries({
    'get-settings':()=>structuredClone(settings), 'get-chats':()=>[], 'save-chats':()=>true,
    'save-settings':()=>true, 'is-maximized':()=>false, 'unmaximize-window':()=>true,
    'maximize-window':()=>true, 'get-app-version':()=> 'test', 'stop-stream':(_,ids)=>{stopped.push(ids);return true;},
    'list-agent-workspaces':()=>[], 'list-agent-runs':()=>[],
    'fetch-provider-models':fetchModels
})) ipcMain.handle(name,handler);
ipcMain.on('update-titlebar-theme',()=>{});
ipcMain.on('send-message-stream',(_,data)=>sent.push(data));
const hardStop=setTimeout(()=>{console.error('Electron smoke test timed out');app.exit(2);},30000);
app.whenReady().then(async()=> {
    const w=new BrowserWindow({show:false,width:1200,height:process.env.CHAT_IN_ONE_TEST_SCREENSHOT?1050:800,webPreferences:{
        preload:path.join(repo,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true,
        backgroundThrottling:false,offscreen:!!process.env.CHAT_IN_ONE_TEST_SCREENSHOT}});
    const errors=[];
    w.webContents.on('console-message',(event,...args)=>{
        const message=event.message ?? args[1];
        if (/ReferenceError|TypeError|SyntaxError|Refused to execute|Failed to load/i.test(message||'')) errors.push(String(message));
    });
    try {
        await w.loadFile(path.join(repo,'index.html'));
        const facts=await w.webContents.executeJavaScript(`(async()=>{
            const checks={};
            const assert=(condition,label)=>{ if(!condition) throw new Error(label); checks[label]=true; };
            assert(typeof hljs === 'object' && hljs.getLanguage('javascript'), 'browser highlighter loaded');
            const controls=document.createElement('div');
            controls.innerHTML=renderMarkdownSafe('\x60\x60\x60javascript\\nconst x = 1;\\n\x60\x60\x60');
            assert(controls.querySelectorAll('.code-copy-btn').length===1 && controls.querySelectorAll('.code-preview-btn').length===1,'trusted code buttons survive sanitizing');
            assert(controls.querySelector('.hljs-keyword'),'syntax highlighting applied');
            const malicious=document.createElement('div'); malicious.innerHTML=renderMarkdownSafe('<button onclick="alert(1)">bad</button><img src="x" onerror="alert(1)">');
            assert(!malicious.querySelector('button') && !malicious.querySelector('[onclick],[onerror]'),'untrusted controls and handlers removed');
            assert(document.querySelectorAll('#enable-thinking').length===1 && document.querySelectorAll('#conversation-enable-thinking').length===1,'thinking control IDs unique');
            openSettings(); document.getElementById('enable-thinking').checked=false;
            await document.getElementById('fetch-models-btn').onclick();
            const dialog=document.getElementById('model-selection-modal');
            const options=()=>[...dialog.querySelectorAll('.model-selection-item')];
            const optionFor=id=>options().find(item=>item.dataset.modelId===id);
            assert(dialog && dialog.querySelector('.model-selection-title').textContent==='选择要添加的模型' && dialog.textContent.includes('勾选要添加的模型'),'fetching opens the add-model dialog with its own title and hint');
            assert(options().length===4 && options().every(item=>item.querySelector('input[type="checkbox"]')),'every fetched model is offered with a checkbox');
            assert(optionFor('same-model').querySelector('input').checked && !optionFor('kimi-k2.6').querySelector('input').checked,'models already in the directory start checked');
            dialog.querySelector('.model-select-all').click();
            assert(options().every(item=>item.querySelector('input').checked),'select all ticks every listed model');
            dialog.querySelector('.model-select-all').click();
            assert(options().every(item=>!item.querySelector('input').checked),'select all toggles back to none');
            optionFor('same-model').querySelector('input').click();
            optionFor('kimi-k2.6').querySelector('input').click();
            dialog.querySelector('.model-selection-footer .btn-primary').click();
            assert(!document.getElementById('model-selection-modal'),'confirming the selection closes the dialog');
            assert(JSON.parse(tempProviders[0].allModels).length===2 && tempProviders[0].visibleModels.split(',').map(value=>value.trim()).sort().join(',')==='kimi-k2.6,same-model','only checked models join the directory');
            const fetchedModel=JSON.parse(tempProviders[0].allModels).find(model=>model.id==='same-model');
            assert(fetchedModel.default_parameters.temperature===0.7 && fetchedModel.top_provider.max_completion_tokens===32768 && fetchedModel.supported_parameters.includes('temperature') && fetchedModel.capabilities.vision===true,'provider settings preserve raw parameter and capability metadata');
            const directoryRow=[...document.querySelectorAll('.model-directory-row')].find(row=>row.dataset.modelId==='same-model');
            assert(directoryRow.querySelector('.model-id-input').value==='same-model' && directoryRow.querySelector('.model-name-input').value==='','the directory keeps the request id and leaves the display name empty');
            const fetchedCard=directoryRow.querySelector('.model-directory-row-details');
            assert(!fetchedCard.classList.contains('expanded') && directoryRow.querySelector('.model-info-toggle').getAttribute('aria-expanded')==='false','model details start collapsed behind the expander');
            directoryRow.querySelector('.model-info-toggle').click();
            assert(fetchedCard.classList.contains('expanded') && fetchedCard.querySelector('input[aria-label="上下文窗口（Token）"]').value==='131072' && fetchedCard.querySelector('input[aria-label="最大输出上限（Token）"]').value==='32768' && [...fetchedCard.querySelectorAll('input')].every(input=>input.readOnly||input.disabled),'expanded model details stay read-only');
            const unknownRow=[...document.querySelectorAll('.model-directory-row')].find(row=>row.dataset.modelId==='kimi-k2.6');
            unknownRow.querySelector('.model-info-toggle').click();
            const unknownCard=unknownRow.querySelector('.model-directory-row-details');
            assert(unknownCard.querySelector('input[aria-label="上下文窗口（Token）"]').value==='未提供' && unknownCard.textContent.includes('实际限制以服务端为准') && unknownCard.textContent.includes('不表示模型不支持图片'),'unpublished model details stay unknown with server-decides hints');
            const displayNameInput=directoryRow.querySelector('.model-name-input');
            displayNameInput.value='同款模型'; displayNameInput.dispatchEvent(new Event('input'));
            assert(JSON.parse(tempProviders[0].allModels).find(model=>model.id==='same-model').name==='同款模型' && getModelDisplayName(tempProviders[0],'same-model')==='同款模型','the display name is stored without changing the request id');
            // v2.3 M3 AC-3: model metadata editor saves context window, output
            // cap, input modalities, reasoning efforts/default and compat switches.
            const metaToggle=directoryRow.querySelector('.model-meta-edit-toggle');
            const metaHost=directoryRow.querySelector('.model-meta-edit');
            assert(metaToggle && metaToggle.textContent==='编辑元数据' && metaToggle.getAttribute('aria-expanded')==='false' && metaHost.hidden,'model metadata editor is collapsed until opened');
            metaToggle.click();
            assert(!metaHost.hidden && metaToggle.getAttribute('aria-expanded')==='true','clicking edit metadata opens the editor');
            const setNumberMeta=(cls,value)=>{const input=metaHost.querySelector('.'+cls);input.value=String(value);input.dispatchEvent(new Event('change'));};
            setNumberMeta('model-meta-contextWindow',200000);
            setNumberMeta('model-meta-maxOutputTokens',16000);
            const imageModality=metaHost.querySelector('input[data-modality="image"]');
            imageModality.checked=true;imageModality.dispatchEvent(new Event('change'));
            const effortsInput=metaHost.querySelector('.model-meta-efforts');
            effortsInput.value='off=\\nlow=low\\nhigh=high';effortsInput.dispatchEvent(new Event('change'));
            const defaultEffortSelect=metaHost.querySelector('.model-meta-default-effort');
            defaultEffortSelect.value='high';defaultEffortSelect.dispatchEvent(new Event('change'));
            const compatMaxTokens=metaHost.querySelector('.model-meta-compat-maxTokensField');
            compatMaxTokens.value='max_completion_tokens';compatMaxTokens.dispatchEvent(new Event('change'));
            const compatSystemRole=metaHost.querySelector('.model-meta-compat-systemRole');
            compatSystemRole.value='developer';compatSystemRole.dispatchEvent(new Event('change'));
            const compatEcho=metaHost.querySelector('.model-meta-compat-requiresReasoningContentOnAssistantMessages');
            compatEcho.checked=true;compatEcho.dispatchEvent(new Event('change'));
            const editedModel=JSON.parse(tempProviders[0].allModels).find(model=>model.id==='same-model');
            assert(editedModel.contextWindow===200000 && editedModel.maxOutputTokens===16000 && editedModel.inputModalities.join()==='text,image','metadata editor stores context window, output cap and input modalities');
            assert(editedModel.reasoningEfforts&&editedModel.reasoningEfforts.high==='high' && editedModel.reasoningEfforts.off==='' && editedModel.defaultEffort==='high','metadata editor stores reasoning efforts and default level');
            assert(editedModel.compat&&editedModel.compat.maxTokensField==='max_completion_tokens' && editedModel.compat.systemRole==='developer' && editedModel.compat.requiresReasoningContentOnAssistantMessages===true,'metadata editor stores compat switches');
            await handleSettingsSave({preventDefault(){}});
            assert(state.settings.enableThinking===false,'global thinking setting saved');
            const savedModel=JSON.parse(state.settings.providers.find(provider=>provider.id==='p1').allModels).find(model=>model.id==='same-model');
            assert(savedModel.contextWindow===200000 && savedModel.maxOutputTokens===16000 && savedModel.inputModalities.join()==='text,image' && savedModel.reasoningEfforts.high==='high' && savedModel.defaultEffort==='high' && savedModel.compat.systemRole==='developer','AC-3: model metadata edits persist through settings save');
            state.settings.enableThinking=true;
            const activeChat=state.chats.find(c=>c.id===state.currentChatId);
            const waitForMetadata=async()=>{
                for(let i=0;i<100 && document.getElementById('model-parameter-status').textContent.includes('正在');i++) await new Promise(resolve=>setTimeout(resolve,20));
                if(document.getElementById('model-parameter-status').textContent.includes('正在')) throw new Error('metadata did not finish');
            };
            activeChat.model='p1|same-model';
            openConversationSettings();
            const numberIds=['temperature','top-p'];
            const numberInput=id=>document.getElementById(id);
            assert(numberIds.every(id=>numberInput(id).type==='number') && !conversationSettingsModal.querySelector('input[type="range"]'),'conversation numeric settings use inputs');
            assert(!document.getElementById('stream-output'),'conversation leaves response format to the server without a stream toggle');
            numberInput('temperature').value='0.25';
            await waitForMetadata();
            assert(numberInput('temperature').value==='0.25' && numberInput('temperature').placeholder.includes('0.7'),'late metadata preserves typed override and echoes default');
            assert(!numberInput('max-output-tokens'),'output override input is removed');
            assert(!numberInput('max-message-count'),'history count input is removed');
            const originalTitle=activeChat.title;
            numberInput('top-p').value='2';document.getElementById('conversation-name').value='invalid title';saveConversationSettings();
            assert(conversationSettingsModal.style.display==='flex' && activeChat.title===originalTitle && activeChat.temperature===undefined,'invalid input cannot partially save settings');
            document.getElementById('conversation-name').value=originalTitle;
            numberInput('temperature').value='0';numberInput('top-p').value='0.8';activeChat.maxOutputTokens=1;activeChat.maxMessageCount=1;
            saveConversationSettings();
            assert(activeChat.temperature===0 && activeChat.topP===0.8 && !Object.hasOwn(activeChat,'maxOutputTokens') && !Object.hasOwn(activeChat,'maxMessageCount'),'saving retains sampling overrides and removes obsolete output and history controls');
            openConversationSettings();await waitForMetadata();
            assert(numberInput('temperature').value==='0' && numberInput('top-p').value==='0.8','saved overrides reopen as values');
            resetModelSettings();saveConversationSettings();
            assert(numberIds.every((id,index)=>!Object.hasOwn(activeChat,['temperature','topP'][index])) && activeChat.modelSettingsVersion===2,'restore defaults clears saved numeric overrides');
            activeChat.model='p1|kimi-k2.6';openConversationSettings();await waitForMetadata();
            assert(numberInput('temperature').value==='' && document.getElementById('temperature-hint').textContent.includes('未提供'),'unpublished defaults remain unknown');
            closeConversationSettings();
            activeChat.model='p1|unsupported';openConversationSettings();await waitForMetadata();
            assert(numberInput('temperature').disabled && numberInput('top-p').disabled,'explicitly unsupported parameters are disabled');
            closeConversationSettings();activeChat.model='p1|fixed';openConversationSettings();await waitForMetadata();
            assert(numberInput('temperature').disabled && numberInput('temperature').placeholder.includes('固定：1'),'server fixed parameter is displayed without an override');
            closeConversationSettings();
            activeChat.model='p1|same-model';
            const p1=state.settings.providers.find(p=>p.id==='p1');const endpoint=p1.endpoint;
            p1.endpoint=endpoint+'/delayed';activeChat.model='p1|same-model';openConversationSettings();
            closeConversationSettings();activeChat.model='p2|same-model';openConversationSettings();await waitForMetadata();
            await new Promise(resolve=>setTimeout(resolve,300));
            assert(numberInput('temperature').placeholder.includes('0.4') && !numberInput('temperature').placeholder.includes('0.7'),'closed form response cannot overwrite reopened model settings');
            closeConversationSettings();p1.endpoint=endpoint+'/failed';activeChat.model='p1|same-model';openConversationSettings();await waitForMetadata();
            assert(document.getElementById('model-parameter-status').textContent.includes('读取失败') && numberInput('temperature').value==='' && !numberInput('temperature').disabled,'metadata failure keeps default mode and manual input usable');
            closeConversationSettings();p1.endpoint=endpoint;
            activeChat.model='p1|kimi-k2.6';openConversationSettings();
            document.getElementById('conversation-enable-thinking').checked=false;saveConversationSettings();
            assert(activeChat.enableThinking===false && state.settings.enableThinking===true,'conversation thinking setting independent');
            // v2.3 M3 AC-7: the reasoning-effort selector is driven by model
            // metadata (reasoningEfforts), not by a model-name hardcode.
            activeChat.model='p1|kimi-k2.6';openConversationSettings();
            assert(document.getElementById('reasoning-effort-setting').style.display!=='none','models declaring reasoningEfforts show the reasoning selector');
            const effortSelect=document.getElementById('conversation-reasoning-effort');
            assert([...effortSelect.options].map(o=>o.value).join(',')==',off,low,high','reasoning selector lists the declared levels');
            effortSelect.value='high';saveConversationSettings();
            assert(activeChat.reasoningEffort==='high','selected reasoning level is saved on the chat');
            openConversationSettings();
            assert(document.getElementById('conversation-reasoning-effort').value==='high','saved reasoning level reopens as selected');
            closeConversationSettings();delete activeChat.reasoningEffort;
            activeChat.model='p1|same-model';openConversationSettings();
            assert(document.getElementById('reasoning-effort-setting').style.display==='none','models without reasoningEfforts hide the reasoning selector');
            closeConversationSettings();
            // v2.3 M3 AC-4: the error card shows the Chinese summary, code,
            // requestId and a copy-diagnostics button (redacted).
            const errorCard=renderMessageItem('assistant',{content:''},{role:'assistant',content:{content:''},status:'error',
                error:'API Error: 429 - too many requests',errorCode:'RATE_LIMIT',requestId:'req-smoke-1',
                diagnostics:{code:'RATE_LIMIT',status:429,requestId:'req-smoke-1',providerId:'p1',modelName:'same-model',endpointHost:'example.invalid',attempts:2,retryable:true}});
            const cardEl=errorCard.querySelector('.agent-error-card');
            assert(cardEl && cardEl.textContent.includes('请求过于频繁') && cardEl.textContent.includes('RATE_LIMIT') && cardEl.textContent.includes('req-smoke-1') && cardEl.querySelector('.agent-error-copy').textContent==='复制诊断信息','AC-4: error card shows Chinese summary, code, requestId and copy diagnostics');
            assert(!cardEl.dataset.diagnostics.includes('apiKey') && cardEl.dataset.diagnostics.includes('req-smoke-1'),'AC-4: diagnostics text is whitelisted and carries the requestId');
            activeChat.model='p1|same-model';delete activeChat.reasoningEffort;
            activeChat.model='p1|same-model';activeChat.temperature=0;rememberConversationModelOverrides(activeChat);
            state.settings.providers.find(provider=>provider.id==='p1').visibleModels+=', unsupported';
            renderSearchableModelSelect();openConversationSettings();await waitForMetadata();
            const pick=id=>{const option=document.querySelector('#model-options-list .select-option[data-value="'+id+'"]');if(!option)throw Error('missing model selector option: '+id);option.click();};
            pick('p2|same-model');await waitForMetadata();
            assert(activeChat.temperature===undefined && numberInput('temperature').value==='' && numberInput('temperature').placeholder.includes('0.4'),'model selector starts another provider with its own defaults');
            const p2Meta=getConversationModelMetadata(state.settings.providers.find(p=>p.id==='p2'),'same-model');
            const p2Info=getModelParameterInfo(p2Meta);
            assert(p2Info.contextWindowTokens===65536 && p2Info.parameters.max_tokens.max===16384 && getModelCapabilityInfo(p2Meta).inputTypes.join()==='text','model switch loads that provider context output cap and image support');
            numberInput('temperature').value='0.3';numberInput('top-p').value='0.85';saveConversationSettings();
            pick('p1|same-model');openConversationSettings();await waitForMetadata();
            assert(numberInput('temperature').value==='0','switching back restores that models manual settings');
            document.getElementById('conversation-name').value='unsaved name';
            pick('p2|same-model');await waitForMetadata();
            assert(numberInput('temperature').value==='0.3' && numberInput('top-p').value==='0.85' && document.getElementById('conversation-name').value==='unsaved name','switching models preserves common form edits and restores separate overrides');
            pick('p1|unsupported');await waitForMetadata();
            assert(numberInput('temperature').disabled && numberInput('top-p').disabled,'unsupported fields update on switch');
            pick('p1|same-model');await waitForMetadata();closeConversationSettings();
            const chat=state.chats.find(c=>c.id===state.currentChatId);
            chat.model='p1|same-model';chat.temperature=0;
            chat.workspaceId='ws-smoke';
            chat.maxOutputTokens=1;chat.maxMessageCount=1;
            messageInput.value='pending'; sendMessage();
            const first=Object.values(state.activeRequests)[0];
            assert(state.isStreaming && first && stopBtn.style.display==='flex','pending send is locked and stoppable');
            messageInput.value='duplicate';sendMessage();createNewChat();switchChat('missing');
            assert(Object.keys(state.activeRequests).length===1 && state.currentChatId===chat.id,'duplicate sends and switching blocked');
            stopChatRequests();
            assert(state.isStreaming,'Agent stop waits for the authoritative stream-end');
            finishChatRequest({requestId:first.requestId,chatId:chat.id,cancelled:true,agentStatus:'cancelled'});
            handleStreamChunk({requestId:first.requestId,chatId:chat.id,content:'late'});
            assert(!state.isStreaming && chat.messages.at(-1).status==='cancelled' && !chat.messages.at(-1).content.content,'stop ignores stale chunks');
            assert(!document.getElementById('agent-mode-toggle') && !document.getElementById('comparison-toggle-btn') && !document.getElementById('multi-model-modal'),'mode switch and comparison entry are removed');
            const legacyChat={id:'legacy-cmp-smoke',title:'旧对比记录',model:'p1|same-model',isComparisonMode:true,
                comparisonModels:['p1|same-model','p2|same-model'],
                messages:[
                    {role:'user',content:{content:'compare question'}},
                    {role:'assistant',comparisonModelId:'p1|same-model',comparisonModelName:'same-model',content:{content:'answer A'},status:'complete'},
                    {role:'assistant',comparisonModelId:'p2|same-model',comparisonModelName:'same-model',content:{content:'partial B'},status:'error',error:'API test error'}
                ]};
            state.chats.push(legacyChat);switchChat(legacyChat.id);
            assert(legacyChat.legacyComparison===true,'old comparison chat is normalised to legacyComparison');
            assert(document.querySelectorAll('.comparison-grid-container .comparison-column').length===2,'legacy comparison renders read-only columns');
            assert(document.getElementById(comparisonColumnId('p1|same-model')).textContent.includes('answer A'),'legacy column A keeps its own history');
            assert(document.getElementById(comparisonColumnId('p2|same-model')).closest('.comparison-column').querySelector('.model-status').textContent==='发生错误','legacy column error status is retained');
            assert(document.getElementById('input-area').style.display==='none','legacy comparison chat hides the input area');
            const legacyCount=legacyChat.messages.length;messageInput.value='blocked';sendMessage();
            assert(Object.keys(state.activeRequests).length===0 && legacyChat.messages.length===legacyCount,'legacy comparison chat cannot send');
            switchChat(chat.id);
            assert(document.getElementById('input-area').style.display!=='none','normal chat input area is restored');
            const probe='let parentAccess,topAccess;try{parentAccess=typeof parent.api}catch(e){parentAccess="blocked"}try{topAccess=typeof top.api}catch(e){topAccess="blocked"}console.log("preview executed", typeof window.api, parentAccess,topAccess);document.body.dataset.probe="ok";';
            const previewMessage=renderMessageItem('assistant',{content:'\x60\x60\x60javascript\\n'+probe+'\\n\x60\x60\x60'});
            messagesList.appendChild(previewMessage);
            previewMessage.querySelector('.code-preview-btn').click();
            for(let i=0;i<60 && !document.getElementById('sandbox-console-output').textContent.includes('preview executed');i++) await new Promise(r=>setTimeout(r,50));
            const output=document.getElementById('sandbox-console-output').textContent;
            assert(output.includes('preview executed undefined blocked blocked'),'JavaScript preview runs without the application bridge');
            closeSandbox();
            openSandbox('<!doctype html><html><head><script>console.log("full html executed")</'+'script></head><body>test</body></html>','html');
            for(let i=0;i<60 && !document.getElementById('sandbox-console-output').textContent.includes('full html executed');i++) await new Promise(r=>setTimeout(r,50));
            assert(document.getElementById('sandbox-console-output').textContent.includes('full html executed'),'full HTML preview executes and forwards console');
            closeSandbox();chat.model='p1|same-model';delete chat.temperature;
            openConversationSettings();await waitForMetadata();
            conversationSettingsModal.querySelector('.conversation-settings-body').scrollTop=10000;
            return checks;
        })()`);
        assert.equal(sent.length,1,'main IPC received one Agent request');
        assert(sent.every(request=>!Object.hasOwn(request,'stream')&&!Object.hasOwn(request,'stream_options')),'renderer requests omit stream configuration');
        assert(sent.every(request=>!Object.hasOwn(request,'mode')&&!Object.hasOwn(request,'isComparisonStream')),'renderer requests omit legacy mode and comparison fields');
        assert.equal(sent[0].workspaceId,'ws-smoke');
        assert.equal(sent[0].permissionMode,'standard');
        assert.equal(sent[0].temperature,0);
        assert(sent.every(request=>!Object.hasOwn(request,'max_tokens')&&!Object.hasOwn(request,'maxTokenParameter')),'obsolete output limits are not sent');
        assert.equal(stopped.length,1);
        assert.deepEqual(stopped[0],[sent[0].requestId]);
        assert.deepEqual(errors,[],'no renderer JavaScript or resource loading errors');
        if (process.env.CHAT_IN_ONE_TEST_SCREENSHOT) {
            await w.webContents.executeJavaScript('document.querySelectorAll(".notification").forEach(item=>item.remove());conversationSettingsModal.querySelector(".conversation-settings-body").scrollTop=conversationSettingsModal.querySelector(".specific-model-settings").offsetTop-24');
            await w.webContents.executeJavaScript('conversationSettingsModal.getAnimations({subtree:true}).forEach(animation=>animation.finish())');
            await w.webContents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
            const bounds=await w.webContents.executeJavaScript('(()=>{const r=conversationSettingsModal.querySelector(".conversation-settings-content").getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)};})()');
            const screenshot=await w.webContents.capturePage(bounds,{stayHidden:true});
            fs.writeFileSync(process.env.CHAT_IN_ONE_TEST_SCREENSHOT,screenshot.toPNG());
        }
        console.log(JSON.stringify({passed:Object.keys(facts).length+7,checks:facts},null,2));
    } catch(error) { console.error(error.stack); console.error(JSON.stringify(errors)); for (const frame of w.webContents.mainFrame.framesInSubtree) { try { console.error(JSON.stringify({url:frame.url,state:await frame.executeJavaScript('({url:location.href,html:document.documentElement.outerHTML.slice(0,2000),api:typeof window.api})')})); } catch (_) {} } process.exitCode=1; }
    finally { clearTimeout(hardStop);w.destroy();app.exit(process.exitCode||0); }
});
