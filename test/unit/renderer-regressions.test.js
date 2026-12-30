const fs = require('fs');
const path = require('path');
const vm = require('vm');

function setup() {
    const column = () => ({ appendChild: jest.fn() });
    const columns = new Map();
    const timers = [];
    const settings = { providers: [{ id:'p1', endpoint:'https://test.invalid/v1', apiKey:'__MASKED__',
        allModels:JSON.stringify([{id:'same-model',capabilities:{vision:true}}]) }], mcpServers:[] };
    const chat = {id:'c1',title:'已有对话',model:'p1|same-model',workspaceId:'ws-test',messages:[]};
    const input = {value:'hello',style:{},focus:jest.fn()};
    const messagesList = { appendChild: jest.fn(), innerHTML: '', querySelectorAll: () => [] };
    const doc = { getElementById:jest.fn(id => columns.get(id) || (id === 'messages-list' ? messagesList : null)),
        querySelector:()=>null, querySelectorAll:()=>[] };
    const context = vm.createContext({ state:{settings,chats:[chat],currentChatId:'c1',activeRequests:{},
        isStreaming:false,isCompressing:false,agentWorkspaces:[]},
        document:doc, window:{api:{sendMessageStream:jest.fn(),saveChats:jest.fn(),stopStream:jest.fn().mockResolvedValue(true),
            summarizeChat:jest.fn(),setPermissionModeAuthoritative:jest.fn().mockResolvedValue({ok:true}),
            getPermissionModeConfirmation:jest.fn().mockResolvedValue({ok:true,facts:[]})}},
        messageInput:input, sendBtn:{style:{}}, stopBtn:{style:{}}, messagesList,
        messageContainer:{appendChild:jest.fn(),classList:{toggle:jest.fn(),add:jest.fn(),remove:jest.fn()}},
        welcomeScreen:{style:{}}, currentChatTitle:{}, alert:jest.fn(), requestAnimationFrame:jest.fn(),
        console, TextDecoder, Uint8Array, atob: data=>Buffer.from(data,'base64').toString('binary'),
        setTimeout:jest.fn((fn, ms) => { timers.push({ fn, ms }); return timers.length; }),
        clearTimeout:jest.fn(),setInterval:jest.fn(()=>2),clearInterval:jest.fn(),
        getAllCompanions:()=>[], generateId: (()=>{let id=0;return()=> 'r'+ ++id;})(),
        detectModelCapabilities:()=>({vision:false}), showNotification:jest.fn() });
    for (const file of ['modelParameters.js','longText.js','messageFormatConverter.js','agent.js','requests.js','chat.js','export.js']) {
        vm.runInContext(fs.readFileSync(path.join(__dirname,'../../src/js',file),'utf8'),context,{filename:file});
    }
    context.renderMessageItem = jest.fn(() => {
        const content = {dataset:{},querySelector:()=>({innerHTML:''})};
        return {querySelector:()=>content,closest:()=>null,replaceWith:jest.fn()};
    });
    context.renderMarkdownSafe=text=>text;
    context.scrollToBottom=jest.fn(); context.renderMessages=jest.fn(); context.saveChats=jest.fn();
    context.renderChatList=jest.fn(); context.renderSearchableModelSelect=jest.fn(); context.renderCompanionsList=jest.fn();
    return { c:context, chat, columns, timers };
}
const part = (name,type,text) => ({name,type,data:'data:'+type+';base64,'+Buffer.from(text).toString('base64')});
const identity = requestId => ({ requestId,chatId:'c1' });

test.each([true, false])('legacy streamOutput=%s does not override the server response format', streamOutput => {
    const { c, chat } = setup(); chat.streamOutput = streamOutput;
    c.sendMessage();
    const request = c.window.api.sendMessageStream.mock.calls[0][0];
    expect(request).not.toHaveProperty('stream');
    expect(request).not.toHaveProperty('stream_options');
});

test('sendMessage builds a single Agent request shape (no mode / comparison fields)', () => {
    const { c, chat } = setup();
    c.sendMessage();
    const request = c.window.api.sendMessageStream.mock.calls[0][0];
    expect(request).toMatchObject({ chatId: 'c1', providerId: 'p1', modelName: 'same-model',
        workspaceId: 'ws-test', permissionMode: 'standard' });
    expect(request.modelCapabilities).toMatchObject({ tools: true });
    expect(Array.isArray(request.agentRunRefs)).toBe(true);
    expect(request).not.toHaveProperty('mode');
    expect(request).not.toHaveProperty('isComparisonStream');
    expect(request).not.toHaveProperty('mcpServerIds');
    expect(c.window.api.sendMessageStream).toHaveBeenCalledTimes(1);

    // v2.1: legacy direct option/fields are ignored; every send is Agent-shaped.
    const legacy = setup();
    legacy.c.messageInput.value = 'quick';
    legacy.c.sendMessage({ direct: true });
    const legacyRequest = legacy.c.window.api.sendMessageStream.mock.calls[0][0];
    expect(legacyRequest).not.toHaveProperty('direct');
    expect(legacyRequest).not.toHaveProperty('mode');
    expect(legacyRequest).not.toHaveProperty('noTools');
    expect(legacyRequest).toMatchObject({ chatId: 'c1', workspaceId: 'ws-test', permissionMode: 'standard' });
    expect(Array.isArray(legacyRequest.agentRunRefs)).toBe(true);
});

test('pending requests lock only their own chat while switching, new chat and other-chat sends work', () => {
    const {c,chat}=setup(); c.sendMessage();
    expect(c.state.isStreaming).toBe(true);
    expect(c.window.api.sendMessageStream).toHaveBeenCalledTimes(1);
    // Same chat cannot double-send while busy.
    c.messageInput.value='again'; c.sendMessage();
    expect(c.window.api.sendMessageStream).toHaveBeenCalledTimes(1);
    expect(c.stopBtn.style.display).toBe('flex');
    // Unknown chat ids are ignored.
    c.switchChat('does-not-exist');
    expect(c.state.currentChatId).toBe(chat.id);
    // Switching to another existing chat works during a run; send controls reflect that chat.
    c.state.chats.push({id:'c2',title:'另一会话',model:'p1|same-model',workspaceId:'ws-test',messages:[]});
    c.switchChat('c2');
    expect(c.state.currentChatId).toBe('c2');
    expect(c.sendBtn.disabled).toBe(false);
    expect(c.stopBtn.style.display).toBe('none');
    // Sending in the second chat runs concurrently without wiping the first chat's request state.
    c.messageInput.value='parallel task';
    c.sendMessage();
    expect(c.window.api.sendMessageStream).toHaveBeenCalledTimes(2);
    expect(Object.keys(c.state.activeRequests).sort()).toEqual(['r1','r2']);
    // Stop in the second chat only stops the second chat's requests.
    c.stopChatRequests();
    expect(c.window.api.stopStream).toHaveBeenLastCalledWith(['r2']);
    // First chat finishes in the background: its message is saved without changing the viewed chat.
    c.finishChatRequest({requestId:'r1',chatId:'c1',finishReason:'stop'});
    expect(chat.messages.filter(m=>m.role==='assistant')).toHaveLength(1);
    expect(c.state.currentChatId).toBe('c2');
    expect(c.state.activeRequests.r2).toBeTruthy();
});

test('switching away and back to a busy chat re-attaches its live active card element', () => {
    const {c,chat}=setup();
    const attached=[];
    const liveEl={querySelector:()=>({innerHTML:''}),replaceWith:jest.fn()};
    c.messagesList.appendChild=jest.fn(el=>{ attached.push(el); });
    c.renderMessages=jest.fn(()=>{ attached.length=0; });
    c.renderActiveRequest=jest.fn(); c.updateActiveRequestStatus=jest.fn();
    c.beginChatRequests([{requestId:'live-1',chatId:'c1',modelName:'same-model',providerId:'p1'}]);
    const tracked=c.state.activeRequests['live-1'];
    tracked.element=liveEl;
    c.state.chats.push({id:'c2',title:'B',model:'p1|same-model',workspaceId:'ws-test',messages:[]});
    c.switchChat('c2');
    expect(attached).not.toContain(liveEl);
    expect(c.state.activeRequests['live-1']).toBe(tracked);
    c.switchChat('c1');
    expect(attached[attached.length-1]).toBe(liveEl);
    expect(c.stopBtn.style.display).toBe('flex');
    expect(chat.messages).toHaveLength(0);
});

test('stopChatRequests waits for the authoritative cancelled stream-end and keeps a 2s fallback', () => {
    const {c,chat,timers}=setup(); c.sendMessage();
    c.handleStreamChunk({...identity('r1'),content:'partial'});
    c.stopChatRequests();
    expect(c.window.api.stopStream).toHaveBeenCalledWith(['r1']);
    expect(chat.messages).toHaveLength(1); // not finalized optimistically
    const fallback = timers.find(item => item.ms === 2000);
    expect(fallback).toBeTruthy();
    fallback.fn();
    expect(chat.messages[1]).toMatchObject({status:'cancelled',content:{content:'partial'}});
    c.handleStreamChunk({...identity('r1'),content:'late'}); c.finishChatRequest({...identity('r1'),error:'late error'});
    expect(chat.messages).toHaveLength(2);
    expect(chat.messages[1].content.content).toBe('partial');
    expect(c.state.isStreaming).toBe(false);
});

test('failed output retains error and partial text after completion arrives', () => {
    const {c,chat}=setup(); c.sendMessage(); c.handleStreamChunk({...identity('r1'),content:'partial'});
    c.finishChatRequest({...identity('r1'),error:'API failed'}); c.finishChatRequest(identity('r1'));
    expect(chat.messages[1]).toMatchObject({status:'error',error:'API failed',content:{content:'partial'}});
    expect(c.prepareMessagesForModel(chat.messages,c.state.settings.providers[0],'same-model')).toHaveLength(1);
});

test('legacy comparison chats are normalised to read-only and cannot send', () => {
    const {c,chat}=setup();
    const legacy = { id:'legacy-cmp', title:'旧对比', model:'p1|same-model', isComparisonMode:true,
        comparisonModels:['p1|same-model','p2|same-model'], messages:[{role:'user',content:'q'}] };
    c.state.chats.push(legacy);
    c.state.currentChatId = legacy.id;
    c.normalizeChatShape(legacy);
    expect(legacy.legacyComparison).toBe(true);
    expect(legacy.isComparisonMode).toBe(true); // legacy fields are never deleted
    expect(legacy.comparisonModels).toEqual(['p1|same-model','p2|same-model']);
    c.normalizeChatShape(legacy);
    expect(legacy.legacyComparison).toBe(true);
    c.messageInput.value = 'hello';
    c.sendMessage();
    expect(c.window.api.sendMessageStream).not.toHaveBeenCalled();
    expect(legacy.messages).toHaveLength(1);
    expect(c.showNotification).toHaveBeenCalledWith(expect.stringContaining('只读'), 'info', 4000);
    expect(chat.messages).toHaveLength(0);

    const oldChat = { id:'old-v125', title:'旧会话', model:'p1|same-model', messages:[{role:'user',content:'old'}] };
    c.normalizeChats([oldChat]);
    expect(oldChat).not.toHaveProperty('legacyComparison');
    expect(oldChat).not.toHaveProperty('mode');
});

test('image attachments preserve vision metadata and reject text-only models', () => {
    const {c}=setup(); const provider=c.state.settings.providers[0];
    const message={role:'user',content:{content:'look',attachments:[part('pic.png','image/png','bytes')]}};
    const content=c.prepareMessagesForModel([message],provider,'same-model')[0].content;
    expect(content[1]).toMatchObject({type:'image_url',image_url:{url:expect.stringContaining('data:image/png;base64,')}});
    const noVision={...provider,allModels:JSON.stringify([{id:'same-model',capabilities:{vision:false}}])};
    expect(()=>c.prepareMessagesForModel([message],noVision,'same-model')).toThrow('不支持图片');
});

test('PDF uses file input, UTF-8 text becomes text and unsupported binary is rejected', () => {
    const {c}=setup(); const provider=c.state.settings.providers[0];
    const pdf={role:'user',content:{attachments:[part('report.pdf','application/pdf','%PDF')]}};
    expect(c.prepareMessagesForModel([pdf],provider,'same-model')[0].content[0]).toMatchObject({type:'file',file:{filename:'report.pdf',file_data:expect.stringContaining('data:application/pdf;base64,')}});
    const txt={role:'user',content:{content:'read',attachments:[part('notes.txt','text/plain','中文文本')]}};
    expect(c.prepareMessagesForModel([txt],provider,'text-only')[0].content).toContain('中文文本');
    expect(()=>c.attachmentContentPart(part('archive.zip','application/zip','binary'))).toThrow('暂不支持');
});

test('send retains temperature zero and does not commit unsupported attachments', () => {
    const {c,chat,columns}=setup(); chat.temperature=0; c.sendMessage();
    expect(c.window.api.sendMessageStream.mock.calls[0][0].temperature).toBe(0);
    c.finishChatRequest(identity('r1'));
    columns.set('attachments-list',{querySelectorAll:()=>[{dataset:{fileName:'bad.zip',fileType:'application/zip',fileData:'data:application/zip;base64,Yg=='}}]});
    const count=chat.messages.length; c.messageInput.value='bad'; c.sendMessage();
    expect(chat.messages).toHaveLength(count);
    expect(c.messageInput.value).toBe('bad');
    expect(c.window.api.sendMessageStream).toHaveBeenCalledTimes(1);
});

test('compression includes the previous summary, locks changes and preserves messages appended during the await', async () => {
    const {c,chat}=setup();
    chat.messages=[{role:'system',content:'[对话摘要] previous facts'},...Array.from({length:8},(_,i)=>({role:'user',content:'m'+i}))];
    let resolve; c.window.api.summarizeChat.mockImplementation(()=>new Promise(r=>resolve=r));
    const pending=c.compressCurrentChatContext();
    expect(c.state.isCompressing).toBe(true); expect(c.sendBtn.disabled).toBe(true);
    expect(c.window.api.summarizeChat.mock.calls[0][0].messages[0].content).toContain('previous facts');
    c.sendMessage(); c.switchChat('other'); expect(c.window.api.sendMessageStream).not.toHaveBeenCalled();
    const appended={role:'user',content:'new during compression'}; chat.messages.push(appended);
    resolve({ok:true,summary:'combined memory'}); await pending;
    expect(chat.messages).toHaveLength(8); expect(chat.messages[0].content).toContain('combined memory');
    expect(chat.messages.at(-1)).toBe(appended); expect(c.state.isCompressing).toBe(false); expect(c.sendBtn.disabled).toBe(false);
});

test('compression refuses to overwrite edited history and releases controls on failure', async () => {
    const {c,chat}=setup(); chat.messages=Array.from({length:9},(_,i)=>({role:'user',content:'m'+i}));
    let resolve; c.window.api.summarizeChat.mockImplementation(()=>new Promise(r=>resolve=r));
    const pending=c.compressCurrentChatContext(); const edited={role:'user',content:'edited'}; chat.messages[0]=edited;
    resolve({ok:true,summary:'stale summary'}); await pending;
    expect(chat.messages[0]).toBe(edited); expect(c.showNotification).toHaveBeenCalledWith(expect.stringContaining('已发生变化'),'error',6000);
    expect(c.state.isCompressing).toBe(false);
});

test('compression failure keeps the complete original history', async () => {
    const {c,chat}=setup(); chat.messages=Array.from({length:9},(_,i)=>({role:'user',content:'m'+i}));
    const snapshot=chat.messages.slice(); c.window.api.summarizeChat.mockRejectedValue(new Error('offline'));
    await c.compressCurrentChatContext(); expect(chat.messages).toEqual(snapshot); expect(c.state.isCompressing).toBe(false);
});

test('PDF base64 is not tokenized as plain text in context estimates', () => {
    const {c}=setup(); vm.runInContext(fs.readFileSync(path.join(__dirname,'../../src/js/utils.js'),'utf8'),c);
    const content=[{type:'text',text:'question'},{type:'file',file:{filename:'x.pdf',file_data:'data:application/pdf;base64,'+'a'.repeat(1000000)}}];
    expect(c.estimateTokensFromMessageContent(content)).toBeLessThan(2000);
});

test('invalid provider is rejected before committing the user message or dispatching', () => {
    const {c,chat}=setup(); chat.model='missing|same-model';
    c.sendMessage(); expect(chat.messages).toHaveLength(0); expect(c.window.api.sendMessageStream).not.toHaveBeenCalled();
    expect(c.state.isStreaming).toBe(false); expect(c.messageInput.value).toBe('hello');
});

test('compression keeps text from legacy multimodal content arrays', async () => {
    const {c,chat}=setup(); chat.messages=Array.from({length:9},(_,i)=>({role:'user',content:'m'+i}));
    chat.messages[0].content=[{type:'text',text:'legacy fact'}];
    c.window.api.summarizeChat.mockResolvedValue({ok:true,summary:'memory'});
    await c.compressCurrentChatContext();
    expect(c.window.api.summarizeChat.mock.calls[0][0].messages[0].content).toContain('legacy fact');
});

test('send omits unspecified sampling and output limits instead of substituting local defaults', () => {
    const {c}=setup();c.sendMessage();const sent=c.window.api.sendMessageStream.mock.calls[0][0];
    for(const key of ['temperature','top_p','max_tokens'])expect(sent).not.toHaveProperty(key);
});

test('removed history count is ignored and both request and context preview retain the full history', () => {
    const {c,chat}=setup();chat.modelSettingsVersion=2;chat.maxMessageCount=1;
    chat.messages=[{role:'system',content:'memory'},...Array.from({length:30},(_,i)=>({role:'user',content:'m'+i}))];
    c.sendMessage();const sent=c.window.api.sendMessageStream.mock.calls[0][0];
    expect(sent.messages).toHaveLength(32);expect(sent.messages[0].content).toBe('memory');
    expect(c.buildMessagesForModelPreview(chat)).toHaveLength(32);
});

test('removed output overrides are ignored even after JSON reload with a published output cap', () => {
    const {c,chat}=setup();Object.assign(chat,JSON.parse('{"modelSettingsVersion":2,"maxOutputTokens":1,"modelParameterOverrides":{"p1|same-model":{"max_tokens":1}}}'));
    c.state.settings.providers[0].allModels=JSON.stringify([{id:'same-model',supported_parameters:['temperature','top_p','max_completion_tokens'],top_provider:{max_completion_tokens:32768}}]);
    c.sendMessage();const sent=c.window.api.sendMessageStream.mock.calls[0][0];
    for(const key of ['max_tokens','max_completion_tokens','max_output_tokens','maxTokenParameter'])expect(sent).not.toHaveProperty(key);
});

test('output-limit termination retains a warning and both timings on the Agent message', () => {
    const {c,chat}=setup();c.sendMessage();c.handleStreamChunk({...identity('r1'),content:'partial',firstTokenLatency:600});
    c.finishChatRequest({...identity('r1'),finishReason:'length',totalDurationMs:12345,agentStatus:'completed'});
    expect(chat.messages[1]).toMatchObject({status:'complete',finishReason:'length',firstTokenLatency:600,totalDurationMs:12345,
        warning:expect.stringContaining('输出长度上限'),content:{content:'partial'}});
    expect(chat.messages[1].agent).toMatchObject({status:'completed'});
    expect(c.state.isStreaming).toBe(false);expect(c.sendBtn.disabled).toBe(false);
});

test('approximate context estimates warn but do not truncate or block a million-character input', () => {
    const {c}=setup();vm.runInContext(fs.readFileSync(path.join(__dirname,'../../src/js/utils.js'),'utf8'),c);
    c.state.settings.providers[0].allModels=JSON.stringify([{id:'same-model',context_length:8192}]);
    const text='长'.repeat(1000000);c.messageInput.value=text;c.sendMessage();
    expect(c.window.api.sendMessageStream).toHaveBeenCalledTimes(1);
    expect(c.window.api.sendMessageStream.mock.calls[0][0].messages[0].content).toBe(text);
    expect(c.showNotification).toHaveBeenCalledWith(expect.stringContaining('完整输入仍会发送'),'warning',8000);
});

test('high-frequency chunks are buffered for one scheduled render and stop fallback preserves all unpainted content', () => {
    const {c,chat,timers}=setup();c.sendMessage();
    for(let i=0;i<1000;i++)c.handleStreamChunk({...identity('r1'),content:'字'});
    expect(timers.filter(item => item.ms === 100).length).toBe(1);
    c.stopChatRequests();
    const fallback = timers.find(item => item.ms === 2000);
    expect(fallback).toBeTruthy();
    fallback.fn();
    expect(chat.messages[1].content.content).toBe('字'.repeat(1000));
    expect(c.clearInterval).toHaveBeenCalled();
});

test('attachment validation uses the same refreshed input modalities as model capability cards', () => {
    const {c}=setup(),provider=c.state.settings.providers[0];
    c.rememberProviderModelMetadata(provider,[{id:'same-model',capabilities:{vision:true},architecture:{input_modalities:['text']}}]);
    expect(c.getStoredModelCapabilities(provider,'same-model').vision).toBe(false);
    c.rememberProviderModelMetadata(provider,[{id:'same-model',capabilities:{vision:false},architecture:{input_modalities:['text','image']}}]);
    expect(c.getStoredModelCapabilities(provider,'same-model').vision).toBe(true);
});

test('PB-B1 (v2.6.3): permission grade is per-chat only (no global fallback) and switching chats keeps each chat own grade', () => {
    const {c,chat}=setup();
    const Agent=vm.runInContext('Agent',c);
    c.state.agentPermissionMode='full-auto';
    expect(Agent.getPermissionMode(chat)).toBe('standard');
    const other={id:'c2',title:'另一个',model:'p1|same-model',messages:[],workspaceId:'ws-test'};
    c.state.chats.push(other);
    chat.permissionMode='full-auto';
    expect(Agent.getPermissionMode(other)).toBe('standard');
    expect(Agent.getPermissionMode(chat)).toBe('full-auto');
    c.window.api.setPermissionModeAuthoritative.mockClear();
    c.switchChat('c2');
    // Switching away no longer silently resets this chat to standard:
    // other chat stays standard (isolated), original chat keeps its own grade.
    expect(chat.permissionMode).toBe('full-auto');
    expect(c.window.api.setPermissionModeAuthoritative).not.toHaveBeenCalledWith({mode:'standard',chatId:'c1'});
    expect(Agent.getPermissionMode(other)).toBe('standard');
    c.state.agentPermissionMode='standard';
    Agent.setPermissionMode('readonly', other);
    expect(other.permissionMode).toBe('readonly');
    expect(c.state.agentPermissionMode).toBe('standard');
    expect(Agent.getPermissionMode(chat)).toBe('full-auto');
});

test('PB-A5: importChats strips session/MCP/workspace fields, validates workspaceId, marks legacy comparison and export drops permissionMode', () => {
    const {c}=setup();
    c.state.agentWorkspaces=[{id:'ws-valid',name:'valid',path:'C:\\valid'}];
    const imported=[
        { id:'imp-bad', title:'恶意导入', model:'p1|same-model', permissionMode:'full-auto',
            workspaceId:'ws-invalid', workspaceSkipped:true, mcpServerIds:['everything'],
            messages:[{role:'user',content:{content:'hi'}}] },
        { id:'imp-valid', title:'合法工作区', model:'p1|same-model', workspaceId:'ws-valid',
            permissionMode:'full-auto', messages:[{role:'user',content:{content:'hi'}}] },
        { id:'imp-cmp', title:'旧对比', model:'p1|same-model', isComparisonMode:true,
            messages:[{role:'user',content:{content:'q'}},{role:'assistant',comparisonModelId:'p1|same-model',content:{content:'A'}}] },
        { id:'imp-v125', title:'旧会话', model:'p1|same-model', messages:[{role:'user',content:{content:'old'}}] }
    ];
    c.FileReader=class { readAsText(){ this.onload({target:{result:JSON.stringify(imported)}}); } };
    c.importChats({target:{files:[{}],value:''}});
    const bad=c.state.chats.find(item=>item.id==='imp-bad');
    expect(bad).toBeTruthy();
    expect(bad).not.toHaveProperty('permissionMode');
    expect(bad).not.toHaveProperty('mcpServerIds');
    expect(bad).not.toHaveProperty('workspaceSkipped');
    expect(bad).not.toHaveProperty('workspaceId');
    const valid=c.state.chats.find(item=>item.id==='imp-valid');
    expect(valid).not.toHaveProperty('permissionMode');
    expect(valid.workspaceId).toBe('ws-valid');
    const cmp=c.state.chats.find(item=>item.id==='imp-cmp');
    expect(cmp.legacyComparison).toBe(true);
    expect(cmp.isComparisonMode).toBe(true);
    const v125=c.state.chats.find(item=>item.id==='imp-v125');
    expect(v125).not.toHaveProperty('mode');
    expect(v125.legacyComparison).toBeUndefined();
    expect(c.alert).toHaveBeenCalledWith(expect.stringContaining('导入成功'));

    const exported=c.prepareChatsForExport([{...valid,permissionMode:'full-auto'}]);
    expect(exported[0].schemaVersion).toBe(2);
    expect(exported[0]).not.toHaveProperty('permissionMode');
});

test('v2.1: getSidebarWorkspaces keeps default first and sorts other workspaces by recent chat activity', () => {
    const {c}=setup();
    const Agent=vm.runInContext('Agent',c);
    c.state.agentWorkspaces=[
        {id:'ws-default',name:'默认工作区',path:'C:\\default',addedAt:1},
        {id:'ws-a',name:'A',path:'C:\\a',addedAt:1},
        {id:'ws-b',name:'B',path:'C:\\b',addedAt:2}
    ];
    c.state.chats=[{id:'cb',workspaceId:'ws-b',messages:[]},{id:'ca',workspaceId:'ws-a',messages:[]}];
    expect(Agent.getSidebarWorkspaces().map(w=>w.id)).toEqual(['ws-default','ws-b','ws-a']);
    expect(Agent.sidebarGroupOf(c.state.chats[0])).toEqual({kind:'workspace',workspaceId:'ws-b'});
    expect(Agent.sidebarGroupOf({id:'x',messages:[]})).toEqual({kind:'unassigned',workspaceId:''});
    expect(Agent.sidebarGroupOf({id:'y',legacyComparison:true})).toEqual({kind:'legacy-comparison',workspaceId:''});
    c.state.chats=[];
    c.state.agentWorkspaces=[{id:'ws-a',name:'A',path:'C:\\a',addedAt:1},{id:'ws-b',name:'B',path:'C:\\b',addedAt:2}];
    expect(Agent.getSidebarWorkspaces().map(w=>w.id)[0]).toBe('ws-default');
});

test('v2.1: createNewChat binds the target workspace and reuses an existing blank chat in that workspace', () => {
    const {c}=setup();
    c.state.agentWorkspaces=[{id:'ws-default',name:'默认工作区',path:'C:\\default',addedAt:1},{id:'ws-a',name:'A',path:'C:\\a',addedAt:1}];
    c.state.chats=[];
    c.state.currentChatId=null;
    const firstId=c.createNewChat('ws-a');
    expect(c.state.chats).toHaveLength(1);
    expect(c.state.chats[0].workspaceId).toBe('ws-a');
    expect(c.state.chats[0]).not.toHaveProperty('workspaceSkipped');
    const secondId=c.createNewChat('ws-a');
    expect(secondId).toBe(firstId);
    expect(c.state.chats).toHaveLength(1);
    const fallbackId=c.createNewChat('not-registered');
    expect(c.state.chats.find(ch=>ch.id===fallbackId).workspaceId).toBe('ws-default');
});

test('V21-S3: collapsed workspace localStorage parsing is bounded', () => {
    const {c}=setup();
    let raw=JSON.stringify(Array.from({length:300},(_,i)=>'ws-'+i));
    c.localStorage={getItem:()=>raw,setItem:()=>{}};
    expect(c.loadCollapsedWorkspaces().size).toBe(200);
    raw='x'.repeat(5000);
    expect(c.loadCollapsedWorkspaces().size).toBe(0);
    raw=JSON.stringify(['a'.repeat(201)]);
    expect(c.loadCollapsedWorkspaces().size).toBe(0);
});

test('global MCP: all enabled servers are sent for every chat without per-chat selection', () => {
    const { c, chat } = setup();
    c.getEnabledMcpServerIds = () => ['mcp-global-a', 'mcp-global-b'];
    chat.mcpServerIds = ['mcp-only-old-chat'];
    c.sendMessage();
    const req = c.window.api.sendMessageStream.mock.calls[0][0];
    expect(req.mcpServerIds).toEqual(['mcp-global-a', 'mcp-global-b']);
});
