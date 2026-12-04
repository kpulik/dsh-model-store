/* Browser half. React and Cordis are supplied by the Harness loader. */
window.__ModuleLoader__.load({
  id: 'dsh-model-store',
  factory(require) {
    const R = require('react');
    const h = R.createElement;
    const { useEffect, useRef, useState } = R;
    const id = 'dsh-model-store';
    const en = {
      title: 'Model store', browse: 'Browse', library: 'Library', host: 'Host memory',
      searchLabel: 'Search public GGUF models on Hugging Face', searchHint: 'Model family, repository, or Hugging Face URL', search: 'Search',
      try: 'Try a model family', searching: 'Searching Hugging Face…', results: 'Repositories',
      noMatches: 'No matching GGUF repositories. Try another model family or publisher.', downloads: '{n} downloads',
      back: 'Back to repositories', context: 'Context length', tokens: '{n} tokens', files: 'GGUF files',
      loadingFiles: 'Reading repository files…', noFiles: 'No supported standalone GGUF files in this revision.',
      disk: 'On disk', memory: 'Estimated memory', review: 'Review download', confirm: 'Download file', cancel: 'Cancel',
      destination: 'Library folder', source: 'Source', revision: 'Revision', noSize: 'Unknown',
      unknownFit: 'Fit unknown', configured: 'Changing context updates the estimate, not the downloaded file.',
      loadingState: 'Reading the host library…', retry: 'Retry', stateFailed: 'Could not read host state',
      searchFailed: 'Search failed', detailsFailed: 'Could not read files', actionFailed: 'Download action failed',
      empty: 'No files downloaded yet. Find a repository in Browse and choose a GGUF file.',
      local: 'Downloaded files', transfers: 'Transfers', downloading: 'Downloading', paused: 'Paused', error: 'Failed',
      completed: 'Downloaded', pause: 'Pause', resume: 'Resume', starting: 'Starting…',
      stored: 'In library', status: 'View transfer', localPath: 'File on host', downloadFrom: 'Download from Hugging Face?',
      loadingHardware: 'Reading host memory…', individual: 'Files are saved on the host. Downloading does not load or serve the model.',
      catalogue: 'Compare GGUF files for your hardware before downloading.', progress: 'Download progress',
      hostOf: '{size} total', pinned: 'Pinned revision', examples: 'Try', refreshing: 'Working…',
      downloadAction: 'Review download of {name}', repository: 'View repository on Hugging Face',
    };
    const zh = {
      title: '模型商店', browse: '浏览', library: '本地模型库', host: '主机内存',
      searchLabel: '在 Hugging Face 搜索公开的 GGUF 模型', searchHint: '模型系列、仓库或 Hugging Face 链接', search: '搜索',
      try: '试试模型系列', searching: '正在搜索 Hugging Face…', results: '仓库',
      noMatches: '没有匹配的 GGUF 仓库。请尝试其他模型系列或发布者。', downloads: '{n} 次下载',
      back: '返回仓库列表', context: '上下文长度', tokens: '{n} 个词元', files: 'GGUF 文件',
      loadingFiles: '正在读取仓库文件…', noFiles: '此版本中没有支持的独立 GGUF 文件。',
      disk: '磁盘大小', memory: '预计内存', review: '查看下载信息', confirm: '下载文件', cancel: '取消',
      destination: '模型库目录', source: '来源', revision: '版本', noSize: '未知',
      unknownFit: '内存需求未知', configured: '上下文长度影响内存估算，但不会改变下载的文件。',
      loadingState: '正在读取主机模型库…', retry: '重试', stateFailed: '无法读取主机状态',
      searchFailed: '搜索失败', detailsFailed: '无法读取文件', actionFailed: '下载操作失败',
      empty: '尚未下载文件。请在浏览中选择仓库和 GGUF 文件。', local: '已下载文件', transfers: '传输',
      downloading: '下载中', paused: '已暂停', error: '失败', completed: '已下载', pause: '暂停', resume: '继续', starting: '正在开始…',
      stored: '已在模型库中', status: '查看传输', localPath: '主机上的文件', downloadFrom: '从 Hugging Face 下载？',
      loadingHardware: '正在读取主机内存…', individual: '文件保存在主机上。下载不会加载模型或启动服务。',
      catalogue: '下载前根据主机硬件比较 GGUF 文件。', progress: '下载进度',
      hostOf: '共 {size}', pinned: '固定版本', examples: '试试', refreshing: '正在处理…',
      downloadAction: '查看 {name} 的下载信息', repository: '在 Hugging Face 查看仓库',
    };
    Object.assign(en, {
      targetChanged:'This entry changed. Cancel and review its current state.', byDownloads:'Most downloaded', byLikes:'Most liked', byUpdated:'Recently updated', verify:'Verifying file…', storage:'Library storage', verified:'Verified files', partial:'Partial files', free:'Available on disk', pathDetails:'File details', copy:'Copy file path', copied:'File path copied.', copyFailed:'Could not copy. Select and copy the path in File details.',
      filterVariants:'Filter filenames', variantHint:'e.g. Q4_K_M', filterLocal:'Filter local models', localHint:'Filename or repository', sort:'Sort by', name:'Filename', small:'Smallest first', large:'Largest first', ram:'Least memory', fitOnly:'Likely fits only', notFound:'No files match these filters.', clear:'Clear filters',
      remove:'Delete file', discard:'Discard transfer', removeTitle:'Delete this local file?', discardTitle:'Discard this partial download?', removeNote:'This removes the verified file and its library entry from this host. The Hugging Face repository is unchanged.', discardNote:'Saved progress will be lost. Downloading this file again starts from the beginning.', deleted:'File deleted.', discarded:'Transfer discarded.', freeWarning:'This file exceeds the available disk space.', size:'File size', removedBytes:'Partial bytes',
    });
    Object.assign(zh, {
      targetChanged:'此记录已更改。请取消并查看当前状态。', byDownloads:'下载量最多', byLikes:'获赞最多', byUpdated:'最近更新', verify:'正在验证文件…', storage:'模型库空间', verified:'已验证文件', partial:'未完成文件', free:'磁盘可用空间', pathDetails:'文件信息', copy:'复制文件路径', copied:'已复制文件路径。', copyFailed:'无法复制，请在文件信息中选择并复制路径。',
      filterVariants:'筛选文件名', variantHint:'例如 Q4_K_M', filterLocal:'筛选本地模型', localHint:'文件名或仓库', sort:'排序方式', name:'文件名', small:'从小到大', large:'从大到小', ram:'内存需求从低到高', fitOnly:'仅显示可能适合的文件', notFound:'没有符合筛选条件的文件。', clear:'清除筛选条件',
      remove:'删除文件', discard:'放弃传输', removeTitle:'删除此本地文件？', discardTitle:'放弃此未完成的下载？', removeNote:'将从主机删除此已验证文件及其模型库记录。Hugging Face 仓库不受影响。', discardNote:'已下载的内容将丢失。重新下载将从头开始。', deleted:'文件已删除。', discarded:'已放弃传输。', freeWarning:'此文件超过磁盘可用空间。', size:'文件大小', removedBytes:'已下载字节',
    });
    const css = `
    .hfms{height:100%;min-height:0;overflow:auto;container-type:inline-size;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit}
    .hfms *{box-sizing:border-box}.hfms .sheet{max-width:1040px;margin:auto;padding:28px clamp(20px,4vw,48px) 64px}
    .hfms h1,.hfms h2,.hfms h3,.hfms p{margin:0}.hfms h1{font-size:clamp(26px,3.2vw,36px);font-weight:600;letter-spacing:-.035em;line-height:1.15}
    .hfms h2{font-size:19px;line-height:1.3;letter-spacing:-.02em}.hfms h3{font-size:15px;font-weight:600}.hfms p{line-height:1.55;max-width:72ch}
    .hfms .sub,.hfms small{font-size:13px;color:var(--dsw-alias-label-secondary)}.hfms .header{display:flex;align-items:start;justify-content:space-between;flex-wrap:wrap;gap:14px}
    .hfms .machine{text-align:end;max-width:100%}.hfms .machine strong{display:block;font-size:14px;overflow-wrap:anywhere}.hfms .intro{margin-top:7px}
    .hfms nav{display:flex;gap:18px;border-bottom:1px solid var(--dsw-alias-border-l3);margin:24px 0}.hfms nav button{padding:8px 2px;border:0;border-bottom:2px solid transparent;border-radius:0}
    .hfms nav button[aria-current=page]{border-bottom-color:var(--dsw-alias-label-primary);font-weight:600}.hfms button,.hfms input,.hfms select{font:inherit;color:inherit}
    .hfms button,.hfms select{cursor:pointer}.hfms button,.hfms select,.hfms input{border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-base);padding:7px 12px;font-size:14px}
    .hfms button:disabled{cursor:not-allowed;opacity:.55}.hfms :focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
    .hfms .primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);border-color:transparent;font-weight:550}
    .hfms .quiet{border:0;background:transparent;padding:5px 0;color:var(--dsw-alias-label-secondary);text-align:start}.hfms .examples{display:flex;align-items:center;gap:15px;flex-wrap:wrap;margin-top:8px}
    .hfms .search{display:flex;gap:8px;margin-top:8px}.hfms .search input{flex:1;min-width:0;padding:10px 12px}.hfms .titleLabel{font-size:16px;font-weight:550}
    .hfms section+section,.hfms .block{margin-top:24px}.hfms .headrow,.hfms .actions{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
    .hfms .actions{justify-content:flex-start}.hfms .headrow label{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
    .hfms .list{list-style:none;margin:10px 0 0;padding:0;border-top:1px solid var(--dsw-alias-border-l3)}.hfms .list>li{border-bottom:1px solid var(--dsw-alias-border-l3);padding:13px 0}
    .hfms .repos>li{padding:0}.hfms .repo{width:100%;display:flex;align-items:center;justify-content:space-between;gap:10px;text-align:start;background:transparent;padding:12px 8px;border:0}
    .hfms code,.hfms .mono{font-family:ui-monospace,monospace;font-size:.92em;overflow-wrap:anywhere;word-break:break-word}.hfms .repo small{white-space:nowrap}
    .hfms .row{display:grid;grid-template-columns:minmax(0,1fr) minmax(80px,.28fr) minmax(105px,.37fr) auto;align-items:center;gap:14px}
    .hfms .metric{display:grid;gap:3px;font-size:14px;font-variant-numeric:tabular-nums}.hfms .metric small{font-size:12px}.hfms .fit{font-size:12px;color:var(--dsw-alias-label-secondary)}
    .hfms meter,.hfms progress{display:block;width:100%;max-width:22rem;height:8px;accent-color:var(--dsw-alias-brand-primary)}
    .hfms .note{margin-top:6px;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}.hfms .path{display:block;user-select:text;white-space:normal;overflow-wrap:anywhere}
    .hfms .notice,.hfms .confirm{padding:14px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);border-radius:8px;margin:12px 0}
    .hfms .notice{color:var(--dsw-alias-state-error-primary)}.hfms .notice button{margin:8px 0 0}.hfms .confirm dl{display:grid;grid-template-columns:max-content 1fr;gap:5px 14px;font-size:13px}
    .hfms .confirm dt{color:var(--dsw-alias-label-secondary)}.hfms .confirm dd{margin:0;min-width:0;overflow-wrap:anywhere}.hfms a{color:var(--dsw-alias-brand-primary)}
    .hfms .transfer{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}.hfms .transfer>div{min-width:0;flex:1}.hfms .transfer progress{margin:6px 0}
    @media (hover:hover){.hfms button:enabled:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}.hfms .primary:enabled:hover{color:var(--dsw-alias-label-primary-foreground);background:var(--dsw-alias-button-primary-hover)}}
    @container(max-width:660px){.hfms .row{grid-template-columns:1fr 1fr;gap:10px}.hfms .row>code{grid-column:1/-1}.hfms .row>button{justify-self:start;grid-column:1/-1}.hfms .machine{text-align:start}.hfms .repo{flex-wrap:wrap}.hfms .confirm dl{display:block}.hfms .confirm dd{margin-bottom:5px}}
    .hfms .summaryBox{margin-top:16px;border:1px solid var(--dsw-alias-border-l3);border-radius:8px}.hfms .storage{display:flex;flex-wrap:wrap;gap:16px;padding:16px}.hfms .storage>div{flex:1;min-width:106px}.hfms .storage strong{font-size:20px;font-weight:550}.hfms .folder{border-top:1px solid var(--dsw-alias-border-l3);padding:8px 16px;margin:0;max-width:none;overflow-wrap:anywhere}
    .hfms .tools{margin:14px 0;display:flex;flex-wrap:wrap;gap:12px;align-items:end}.hfms .field{display:grid;gap:4px}.hfms .wide{flex:1;min-width:min(180px,100%)}.hfms .check{display:flex;align-items:center;gap:6px;padding-block:7px;font-size:13px}.hfms .tools input{min-width:0}.hfms .details{margin:7px 0;color:var(--dsw-alias-label-secondary);font-size:13px}.hfms summary{cursor:pointer;width:fit-content}.hfms .details dl,.hfms .deleteDialog dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:7px 14px}.hfms dd{margin:0;overflow-wrap:anywhere}.hfms .amount,.hfms .badge{white-space:nowrap;font-size:13px}.hfms .rowActions{margin-top:9px}.hfms .danger{color:var(--dsw-alias-state-error-primary)}.hfms .deleteDialog{max-width:min(440px,90vw);max-height:85vh;overflow:auto;border:1px solid var(--dsw-alias-border-l3);padding:20px;border-radius:10px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);font-size:14px}.hfms .deleteDialog p{margin-block:10px}.hfms .deleteDialog::backdrop{background:color-mix(in srgb,var(--dsw-alias-label-primary) 30%,transparent)}.hfms .deleteDialog .actions{justify-content:flex-end}
    @media(pointer:coarse){.hfms .search input,.hfms select{font-size:16px}}`;
    const bytes = (n) => {
      if (!Number.isFinite(n) || n < 0) return null;
      let i = 0;
      while (n >= 1024 && i < 4) { n /= 1024; i++; }
      return `${Number(n.toFixed(n < 10 && i ? 2 : 1)).toLocaleString()} ${['B','KiB','MiB','GiB','TiB'][i]}`;
    };
    function Icon() {
      return h('svg', {width:20,height:20,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.6,'aria-hidden':true,strokeLinejoin:'round'},
        h('path',{d:'m3.5 7.5 8.5-4 8.5 4-8.5 4z M3.5 12l8.5 4 8.5-4 M3.5 16.5l8.5 4 8.5-4'}));
    }
    function Store({api,t}) {
      const [tab, setTab] = useState('browse'), [query, setQuery] = useState('');
      const [results,setResults] = useState(null), [repo, setRepo] = useState(''), [context,setContext] = useState(4096);
      const [detail,setDetail] = useState(null), [candidate,setCandidate] = useState(null), [state,setState] = useState(null);
      const [searching, setSearching] = useState(false), [finding,setFinding] = useState(false);
      const [searchErr,setSearchErr] = useState(''), [fileErr,setFileErr] = useState(''), [stateErr,setStateErr] = useState(''), [actionErr,setActionErr] = useState('');
      const [busy,setBusy] = useState(false), lock = useRef(false), mounted = useRef(false);
      const searchSeq = useRef(0), fileSeq = useRef(0), stateSeq = useRef(0), lastSearch = useRef('');
      const heading = useRef(null), previousView = useRef('browse:');
      const [hubOrder,setHubOrder]=useState('downloads'), [variantQuery,setVariantQuery]=useState(''), [variantOrder,setVariantOrder]=useState('small'), [fitOnly,setFitOnly]=useState(false);
      const [localQuery,setLocalQuery]=useState(''), [localOrder,setLocalOrder]=useState('name'), [removeTarget,setRemoveTarget]=useState(null), [feedback,setFeedback]=useState('');
      const dialog=useRef(null), opener=useRef(null), cancelRef=useRef(null);
      useEffect(()=>{if(removeTarget&&dialog.current&&!dialog.current.open){dialog.current.showModal();cancelRef.current?.focus();}},[removeTarget]);
      useEffect(() => {
        const view = tab + ':' + (tab === 'browse' ? repo : '');
        if (previousView.current !== view) heading.current?.focus();
        previousView.current = view;
      }, [tab,repo]);
      const err = (e) => e?.message || String(e);
      const refresh = async () => {
        const seq = ++stateSeq.current;
        try { const next = await api.state(); if (mounted.current && seq===stateSeq.current) {setState(next);setStateErr('');} return next; }
        catch(e) {if (mounted.current && seq===stateSeq.current) setStateErr(err(e)); return null;}
      };
      useEffect(() => {
        mounted.current = true; let stopped=false, timer;
        async function poll() {const s=await refresh(); if(!stopped) timer=setTimeout(poll,s?.jobs?.some(j=>j.status==='downloading')?1200:8500);}
        void poll();
        return () => {mounted.current=false;stopped=true;clearTimeout(timer);searchSeq.current++;fileSeq.current++;stateSeq.current++;};
      },[api]);
      async function search(q,order=hubOrder) {
        q=q.trim(); if (!q) return; const seq=++searchSeq.current;fileSeq.current++;
        lastSearch.current=q; setQuery(q);setSearching(true);setSearchErr('');setResults(null);setRepo('');setCandidate(null);setDetail(null);setActionErr('');
        try {const rows=await api.search(q,order);if(seq===searchSeq.current)setResults(rows);}
        catch(e){if(seq===searchSeq.current)setSearchErr(err(e));}
        finally{if(seq===searchSeq.current)setSearching(false);}
      }
      async function load(r,c) {
        if(r!==repo){setVariantQuery('');setFitOnly(false);}const seq=++fileSeq.current;setRepo(r);setContext(c);setDetail(null);setCandidate(null);setFileErr('');setFinding(true);setActionErr('');
        try {const d=await api.details(r,c);if(seq===fileSeq.current)setDetail(d);}
        catch(e){if(seq===fileSeq.current)setFileErr(err(e));}
        finally{if(seq===fileSeq.current)setFinding(false);}
      }
      async function change(fn,onSuccess) {
        if(lock.current)return;lock.current=true;setBusy(true);setActionErr('');
        try {await fn();if(!mounted.current)return;onSuccess?.();await refresh();}
        catch(e){if(mounted.current)setActionErr(err(e));}
        finally {lock.current=false;if(mounted.current)setBusy(false);}
      }
      const labelBytes = n=>bytes(n) || t('noSize');
      const button = (key,onClick,props={})=>h('button',{type:'button',onClick,...props},t(key));
      const notice=(key,msg,retry)=>msg && h('div',{className:'notice',role:'alert'},h('strong',null,t(key)),h('p',null,msg),retry&&button('retry',retry));
      const jobs=state?.jobs || [], transfers=jobs.filter(j=>j.status!=='completed'), local=jobs.filter(j=>j.status==='completed');
      const select=(label,value,onChange,options)=>h('label',{className:'field'},h('small',null,t(label)),h('select',{value,onChange:e=>onChange(e.target.value)},options.map(([v,k])=>h('option',{key:v,value:v},t(k)))));
      const filter=(label,hint,value,set)=>h('label',{className:'field wide'},h('small',null,t(label)),h('input',{type:'search',value,placeholder:t(hint),onChange:e=>set(e.target.value)}));
      const fileOrders=[['small','small'],['large','large'],['name','name']];
      const shown=(rows,q,sort,withRepo=false)=>rows.filter(j=>(withRepo?`${j.repo} ${j.name}`:j.name).toLowerCase().includes(q.trim().toLowerCase())).sort((a,b)=>{
        const cmp=sort==='ram'?(a.estimate?.bytes??Infinity)-(b.estimate?.bytes??Infinity):sort==='large'?b.size-a.size:sort==='small'?a.size-b.size:0;
        return cmp || a.name.localeCompare(b.name,undefined,{numeric:true});
      });
      const variants=shown((detail?.files||[]).filter(f=>!fitOnly||f.estimate?.label==='Likely fits'),variantQuery,variantOrder);
      const visibleLocal=shown(local,localQuery,localOrder,true);
      const insufficient=f=>Number.isFinite(state?.diskFreeBytes)&&f.size>state.diskFreeBytes;
      const dl=(items)=>h('dl',null,items.map(([k,v])=>h(R.Fragment,{key:k},h('dt',null,k==='SHA-256'?k:t(k)),h('dd',null,v))));
      const openRemove=(j,event)=>{opener.current=event.currentTarget;setActionErr('');setFeedback('');setRemoveTarget({id:j.id,status:j.status,path:j.removePath||j.path});};
      const closeRemove=(success=false)=>{dialog.current?.close();setRemoveTarget(null);(success?heading.current:opener.current)?.focus();};
      const target=removeTarget&&jobs.find(j=>j.id===removeTarget.id && j.status===removeTarget.status && (j.removePath||j.path)===removeTarget.path);
      const isLocal=target?.status==='completed';
      async function copy(j){try{await navigator.clipboard.writeText(j.path);if(mounted.current)setFeedback(t('copied'));}catch{if(mounted.current)setFeedback(t('copyFailed'));}}
      const jumpId=useRef(null);
      const openLibrary=(jobId)=>{jumpId.current=jobId || null;setLocalQuery('');setTab('library');setCandidate(null);};
      useEffect(()=>{if(tab==='library'&&jumpId.current){const row=document.getElementById(`hfms-entry-${jumpId.current}`);if(row){row.focus();jumpId.current=null;}}},[tab,state]);
      function confirm(f) {
        const pair=(key,value)=>h(R.Fragment,{key},h('dt',null,t(key)),h('dd',null,value));
        return h('div',{className:'confirm',role:'group','aria-label':t('downloadFrom')},h('h3',null,t('downloadFrom')),
          h('dl',null,pair('source',`${repo}/${f.name}`),pair('revision',h('code',null,detail.revision)),pair('disk',labelBytes(f.size)),pair('destination',h('code',null,state?.root || t('noSize')))),
          insufficient(f)&&h('p',{className:'notice'},t('freeWarning')),h('div',{className:'actions'},button(busy?'starting':'confirm',()=>change(()=>api.start(repo,detail.revision,f.name),openLibrary),{className:'primary',disabled:busy||!state||insufficient(f)}),button('cancel',()=>setCandidate(null),{disabled:busy})));
      }
      function file(f){
        const existing=jobs.find(j=>j.repo===repo && j.name===f.name && j.revision===detail.revision);
        const e=f.estimate || {}, total=state?.hardware?.totalBytes;
        return h('li',{key:f.name},h('div',{className:'row'},h('code',null,f.name),
          h('span',{className:'metric'},h('small',null,t('disk')),labelBytes(f.size)),
          h('span',{className:'metric'},h('small',null,t('memory')),labelBytes(e.bytes),Number.isFinite(e.bytes)&&total>0?h('meter',{min:0,max:total,value:Math.min(e.bytes,total),'aria-label':t('memory'),'aria-valuetext':labelBytes(e.bytes)}):null,h('span',{className:'fit'},e.label || t('unknownFit'))),
          existing?button(existing.status==='completed'?'stored':'status',()=>openLibrary(existing.id)):button('review',()=>{setActionErr('');setCandidate(f.name);},{disabled:busy||!state,'aria-expanded':candidate===f.name,'aria-label':t('downloadAction',{name:f.name})})),
          e.note && h('p',{className:'note'},e.note),candidate===f.name&&confirm(f));
      }
      const searchForm=h('section',null,h('form',{onSubmit:event=>{event.preventDefault();void search(query);}},
        h('label',{className:'titleLabel',ref:heading,tabIndex:-1,htmlFor:'hfms-search'},t('searchLabel')),h('div',{className:'search'},h('input',{id:'hfms-search',type:'search',maxLength:120,value:query,placeholder:t('searchHint'),onChange:e=>setQuery(e.target.value)}),h('button',{className:'primary',type:'submit',disabled:!query.trim()||searching},t('search')))),
        h('div',{className:'tools'},select('sort',hubOrder,v=>{setHubOrder(v);if(lastSearch.current)void search(query.trim()||lastSearch.current,v);},[['downloads','byDownloads'],['likes','byLikes'],['lastModified','byUpdated']])),
        !results&&!searching&&!searchErr&&h('div',{className:'examples','aria-label':t('try')},h('small',null,t('examples')),...['Qwen','Gemma','Llama'].map(q=>h('button',{key:q,className:'quiet',onClick:()=>search(q)},q))));
      const browse=repo?h('section',null,button('back',()=>{fileSeq.current++;setRepo('');setCandidate(null);setActionErr('');},{className:'quiet',disabled:busy}),
        h('div',{className:'block headrow'},h('h2',{className:'mono',ref:heading,tabIndex:-1},repo),h('a',{href:`https://huggingface.co/${repo.split('/').map(encodeURIComponent).join('/')}`,target:'_blank',rel:'noopener noreferrer'},t('repository'))),
        h('section',{className:'block'},h('div',{className:'headrow'},h('h3',null,t('files')),h('label',null,t('context'),h('select',{value:context,disabled:busy,onChange:e=>load(repo,Number(e.target.value))},...[2048,4096,8192,16384,32768,65536,131072].map(n=>h('option',{key:n,value:n},t('tokens',{n:n.toLocaleString()})))))),
          h('p',{className:'note'},t('configured')),finding&&h('p',{role:'status'},t('loadingFiles')),notice('detailsFailed',fileErr,()=>load(repo,context)),
          detail&&(detail.files.length?h(R.Fragment,null,h('div',{className:'tools'},filter('filterVariants','variantHint',variantQuery,v=>{setVariantQuery(v);setCandidate(null);}),select('sort',variantOrder,setVariantOrder,[...fileOrders,['ram','ram']]),h('label',{className:'check'},h('input',{type:'checkbox',checked:fitOnly,onChange:e=>{setFitOnly(e.target.checked);setCandidate(null);}}),t('fitOnly'))),variants.length?h('ul',{className:'list'},variants.map(file)):h('p',{className:'block'},t('notFound'),' ',button('clear',()=>{setFitOnly(false);setVariantQuery('');}))):h('p',{className:'block'},t('noFiles'))))) :
        h(R.Fragment,null,searchForm,searching&&h('p',{className:'block',role:'status'},t('searching')),notice('searchFailed',searchErr,()=>search(lastSearch.current)),
          results&&h('section',{className:'block'},h('h2',null,t('results')),results.length?h('ul',{className:'list repos'},results.map(r=>h('li',{key:r.id},h('button',{className:'repo',onClick:()=>load(r.id,context)},h('code',null,r.id),h('small',null,t('downloads',{n:Number(r.downloads||0).toLocaleString()})))))):h('p',{className:'sub',role:'status'},t('noMatches'))));
      function job(j) {
        const saved=j.status==='completed';
        return h('li',{key:j.id,id:`hfms-entry-${j.id}`,tabIndex:-1},h('div',{className:'transfer'},h('div',null,h('h3',{className:'mono'},j.name),h('p',{className:'sub'},j.repo)),saved?h('strong',{className:'amount'},labelBytes(j.size)):h('span',{className:'badge'},t(j.status))),
          !saved&&h(R.Fragment,null,h('progress',{max:j.size||1,value:j.received||0,'aria-label':t('progress')}),h('p',{className:'note'},j.status==='downloading'&&j.received===j.size?t('verify'):`${labelBytes(j.received)} / ${labelBytes(j.size)}`),j.error&&h('p',{className:'notice'},j.error)),
          saved&&h('details',{className:'details'},h('summary',null,t('pathDetails')),dl([['localPath',h('code',{className:'path'},j.path)],['revision',h('code',null,j.revision)],['SHA-256',h('code',null,j.sha256)]])),
          h('div',{className:'actions rowActions'},saved?button('copy',()=>copy(j)):j.status==='downloading'?button('pause',()=>change(()=>api.pause(j.id)),{disabled:busy}):button(j.status==='error'?'retry':'resume',()=>change(()=>api.resume(j.id)),{disabled:busy}),
            (saved||((j.status==='paused'||j.status==='error')&&j.removePath))&&button(saved?'remove':'discard',ev=>openRemove(j,ev),{className:'danger',disabled:busy})));
      }
      const library=h(R.Fragment,null,h('h2',{ref:heading,tabIndex:-1},t('library')),h('p',{className:'sub'},t('individual')),
        state&&h('section',{className:'summaryBox','aria-label':t('storage')},h('div',{className:'storage'},...[
          ['verified',local.reduce((n,j)=>n+j.size,0)],['partial',transfers.reduce((n,j)=>n+j.received,0)],['free',state.diskFreeBytes],
        ].map(([k,n])=>h('div',{className:'metric',key:k},h('small',null,t(k)),h('strong',null,labelBytes(n))))),h('p',{className:'note folder'},t('destination'),': ',h('code',null,state.root))),
        transfers.length>0&&h('section',{className:'block'},h('h2',null,t('transfers'),` (${transfers.length})`),h('ul',{className:'list'},transfers.map(job))),
        state&&h('section',{className:'block'},h('h2',null,t('local'),` (${local.length})`),local.length?h(R.Fragment,null,h('div',{className:'tools'},filter('filterLocal','localHint',localQuery,setLocalQuery),select('sort',localOrder,setLocalOrder,fileOrders)),visibleLocal.length?h('ul',{className:'list'},visibleLocal.map(job)):h('p',{className:'block'},t('notFound'),' ',button('clear',()=>setLocalQuery('')))):h('p',{className:'sub'},t('empty'))));
      const removeDialog=removeTarget&&h('dialog',{ref:dialog,className:'deleteDialog','aria-labelledby':'hfms-delete-title',onCancel:e=>{e.preventDefault();if(!busy)closeRemove();}},h('h2',{id:'hfms-delete-title'},t(removeTarget.status==='completed'?'removeTitle':'discardTitle')),
        target?h(R.Fragment,null,h('p',{className:'sub'},t(isLocal?'removeNote':'discardNote')),dl([['source',`${target.repo}/${target.name}`],['revision',h('code',null,target.revision)],[isLocal?'size':'removedBytes',labelBytes(isLocal?target.size:target.received)],['localPath',h('code',null,removeTarget.path)]])):h('p',null,t('targetChanged')),
        notice('actionFailed',actionErr),h('div',{className:'actions'},button('cancel',()=>closeRemove(),{ref:cancelRef,disabled:busy}),target&&button(isLocal?'remove':'discard',()=>change(()=>api.remove(removeTarget.id,removeTarget.status==='completed'?'model':'transfer'),()=>{setFeedback(t(isLocal?'deleted':'discarded'));closeRemove(true);}),{className:'danger',disabled:busy})));
      return h('div',{className:'hfms'},h('style',null,css),h('div',{className:'sheet'},h('header',{className:'header'},h('div',null,h('h1',null,t('title')),h('p',{className:'sub intro'},t('catalogue'))),
        h('div',{className:'machine'},h('small',null,t('host')),h('strong',null,state? t('hostOf',{size:labelBytes(state.hardware?.totalBytes)}):t('loadingHardware')),h('small',null,state?.hardware?.label))),
        h('nav',{'aria-label':t('title')},...['browse','library'].map(k=>h('button',{key:k,'aria-current':k===tab?'page':undefined,onClick:()=>{setTab(k);setActionErr('');setFeedback('');},disabled:busy},t(k),k==='library'&&jobs.length?` (${jobs.length})`:''))),
        notice('stateFailed',stateErr,refresh),!removeTarget&&notice('actionFailed',actionErr),h('p',{role:'status',className:'note'},feedback),removeDialog,!state&&!stateErr&&h('p',{className:'sub',role:'status'},t('loadingState')),tab==='browse'?browse:library));
    }
    return {
      inject:['slots','locale','connection'],
      apply(ctx) {
        ctx.effect(()=>ctx.locale.register(id,{en,zh}),'model store: dictionaries');
        const tr=ctx.locale.bind(id), signal=new AbortController();
        ctx.effect(()=>()=>signal.abort(),'model store: cancel outstanding requests');
        async function call(method,args) {
          const result=await ctx.connection.rpc.call('/api',`modelStore/${method}`,{args},signal.signal);
          if(!result.ok) throw new Error(result.error?.message || result.error?.code || `Failed: ${method}`);
          return result.value;
        }
        const api={
          search:(query,sort='downloads')=>call('search',{query,sort}), details:(repo,context)=>call('details',{repo,context}), state:()=>call('state',{}),
          start:(repo,revision,name)=>call('start',{repo,revision,name}), pause:id=>call('pause',{id}), resume:id=>call('resume',{id}), remove:(id,kind)=>call('remove',{id,kind}),
        };
        ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:id,locale:id,inject:()=>({api})},Store));
        ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({name:'sidebar.panellist',id,order:5,label:()=>tr('title'),locale:id},Icon));
      },
    };
  },
});
