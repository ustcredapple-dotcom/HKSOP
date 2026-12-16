'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {choose}=require('./resolve.cjs'),G=require('./geometry.cjs'),Planning=require('./planning-placeholder.js');
const root=path.resolve(__dirname,'../..'), json=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const encoded=v=>JSON.stringify(v,null,2)+'\n';
function context(){
  const runtime=path.join(root,'library/_build/design');
  const hash=data=>require('node:crypto').createHash('sha256').update(data).digest('hex');
  const mapping=json(path.join(root,'engine/runtime-map.json')).editor;
  const load=name=>require(path.join(runtime,'static',name+'.js'));
  const lib=path.join(root,'library');
  const stale='Build the matching planning catalog with python3 hksop.py catalog build --design-only';
  if(!fs.existsSync(path.join(lib,'catalog-ai-slim.json')))throw Error(stale);
  for(const file of fs.readdirSync(path.join(runtime,'static'))){
    if(!file.endsWith('.js'))continue;
    if(mapping['static/'+file]?.sha256!==hash(fs.readFileSync(path.join(runtime,'static',file))))throw Error(stale);
  }
  const text=fs.readFileSync(path.join(lib,'catalog.json')),catalog=JSON.parse(text),slim=json(path.join(lib,'catalog-ai-slim.json'));
  if(slim.catalogVersion!==catalog.version||slim.catalogSha256!==hash(text)||slim.curationSha256!==hash(fs.readFileSync(path.join(lib,'curation.json'))))throw Error(stale);
  const c={catalog,slim,kits:new Map(catalog.kits.map(k=>[k.id,k])),parts:new Map(catalog.components.map(k=>[k.id,k])),
    B:load('registered-boards'),H:load('global-height'),Collision:load('collision-engine').Engine,P:load('project-file'),
    E:load('optical-engine'),R:load('optical-renderer'),S:load('moving-stages'),Stack:load('stacked-boards'),Manual:load('manual-source-mount')};
  c.B.configure(catalog);
  return c;
}
function newLayout(b,ctx){
  const board=b?.registeredBoardId?ctx.B.normalizeBoard(b,ctx.catalog):{widthMm:600,heightMm:450,thicknessMm:12.5,...ctx.slim.defaultBoard,...b,thread:'M6x1.0',holeDiameterMm:5,mountingHoles:b?.mountingHoles||[]};
  return {board,instances:[],subBoards:[]};
}
function inputPlan(plan,ctx){
  if(!Array.isArray(plan.nodes)||!plan.nodes.length||plan.nodes.length>500)throw Error('Compose requires 1–500 nodes');
  const ids=new Map();
  for(const n of plan.nodes){
    if(!n.id||ids.has(n.id))throw Error('Duplicate or missing design node ID');
    ids.set(n.id,n);
  }
  const extra=[],connections=[];
  for(const edge of plan.connections||[]){
    const a=ids.get(edge.from),b=ids.get(edge.to);
    if(!a||!b)throw Error('Unknown connection endpoint');
    const h1=a.outputHeightMm??a.nominalAxisHeightMm,h2=b.inputHeightMm??b.nominalAxisHeightMm;
    if(!Number.isFinite(h1)||!Number.isFinite(h2)||Math.abs(h1-h2)<=.5){connections.push({from:a.id,to:b.id});continue;}
    const p=edge.via||{xMm:(a.xMm+b.xMm)/2,yMm:(a.yMm+b.yMm)/2};
    const angle=(x,y)=>G.wrap(Math.atan2(y.yMm-x.yMm,y.xMm-x.xMm)*180/Math.PI);
    const d=angle(a,p),out=angle(p,b);
    const n={id:'shift-'+a.id+'-'+b.id,primitive:'height_shift',mode:G.same(d,out)?'straight':'turn90',inDirDeg:d,outDirDeg:out,
      inputHeightMm:h1,outputHeightMm:h2,...p,...(edge.internalOptics?{internalOptics:edge.internalOptics}:{})};
    if(ids.has(n.id))throw Error('Automatic height shift ID conflicts with a node');
    ids.set(n.id,n);extra.push(n);connections.push({from:a.id,to:n.id},{from:n.id,to:b.id});
  }
  return {nodes:[...plan.nodes,...extra],connections};
}
function extensionId(span){
  if(![span.from?.xMm,span.from?.yMm,span.to?.xMm,span.to?.yMm].every(Number.isFinite))throw Error('Specify both support hole coordinates');
  const dx=Math.abs(span.to.xMm-span.from.xMm),dy=Math.abs(span.to.yMm-span.from.yMm),length=Math.max(dx,dy);
  const diagonal=dx>1e-6&&dy>1e-6;
  if(diagonal&&Math.abs(dx-dy)>1e-6 || !length || Math.abs(length/12.5-Math.round(length/12.5))>1e-6)return null;
  return 'extension-'+(diagonal?'ed':'ex')+String(length).replace('.','p')+'-r1';
}
function compose(plan,ctx){
  const layout=newLayout(plan.board,ctx),{nodes,connections}=inputPlan(plan,ctx),modules=new Map();
  for(const n of nodes){
    const r=choose(n,layout,ctx);
    if(r.instance){layout.instances.push(r.instance);continue;}
    if(r.primitive==='stage'){
      const stage=ctx.catalog.stageModules.find(m=>m.id===r.moduleKitId),board=ctx.B.normalizeBoard({registeredBoardId:stage.runtime.topBoardId,registeredBoardRevision:stage.runtime.topBoardRevision},ctx.catalog);
      const p={id:n.id,name:stage.name,board,xMm:n.xMm+stage.centerTopOriginMm.xMm,yMm:n.yMm+stage.centerTopOriginMm.yMm,rotationDeg:0,stageMotion:{moduleId:stage.id,revision:stage.revision,qMm:0}};
      Object.assign(p,ctx.S.snapPlate(layout.board,p,ctx.catalog));layout.subBoards.push(p);
    }else modules.set(r.moduleKitId,(modules.get(r.moduleKitId)||0)+1);
  }
  for(const span of plan.supportSpans||[]){
    const kit=extensionId(span);
    if(!kit||!ctx.kits.has(kit))throw Error('No registered EX/ED extension for support span '+JSON.stringify(span));
    if(![span.from,span.to].every(h=>ctx.B.isHole(layout.board,h,ctx.catalog,{threadOnly:true,excludeMounting:true})))throw Error('Extension endpoints must be usable board holes');
    modules.set(kit,(modules.get(kit)||0)+1);
  }
  // Complete keepouts after all branch and support nodes have their final positions.
  const kits=new Map(ctx.kits),posed=Planning.materialize(layout,kits),worlds=G.inspect(posed,kits,ctx,false).worlds;
  for(const n of layout.instances.filter(i=>i.placeholder)){
    const own=worlds.get(n.id).bounds;
    const neighbors=[...worlds.values()].filter(w=>w.id!==n.id).map(w=>{
      const b=w.bounds,dx=Math.max(0,b.xMin-own.xMax,own.xMin-b.xMax),dy=Math.max(0,b.yMin-own.yMax,own.yMin-b.yMax);
      return {instanceId:w.id,boundsMm:b,minimumBoxGapMm:Math.hypot(dx,dy)};
    }).sort((a,b)=>a.minimumBoxGapMm-b.minimumBoxGapMm);
    const preserved=n.envelopeBudgetMm.keepoutNeighbors.filter(v=>!neighbors.some(x=>x.instanceId===v.instanceId));
    n.envelopeBudgetMm.keepoutNeighbors=[...preserved,...neighbors.slice(0,4)];
    n.wishSpec.envelopeBudgetMm=structuredClone(n.envelopeBudgetMm);
  }
  if(connections.length)layout.planningConnections=connections;
  return ctx.P.create({metadata:{name:plan.name||'HKSOP design',notes:plan.notes||'Provisional optical planning. See the verification and custom wishes.'},
    layout,optical:plan.optical||{},extras:plan.extras||[],moduleQuantities:[...modules],ui:{}},{catalog:ctx.catalog,now:plan.timestamp||new Date().toISOString()});
}
function inspectProject(project,ctx){
  const p=ctx.P.parse(project,{catalog:ctx.catalog}).project,kits=new Map(ctx.kits),layout=Planning.materialize(p.layout,kits);
  const mechanical=G.inspect(layout,kits,ctx);
  const scene=ctx.R.sceneFor(layout,kits,p.optical,[],ctx.E,ctx.catalog);
  let session=ctx.E.createSession(scene,undefined,{pauseOnHeightErrors:true,maxSteps:256,maxSegments:2048,maxBranches:128});
  let batch,events=0;
  do{
    batch=ctx.E.autoAdvance(session,{maxEvents:64,maxMilliseconds:800});session=batch.session;events+=batch.events.length;
  }while(batch.canContinue&&events<4096);
  const issues=[...mechanical.problems,...batch.issues];
  if(p.catalogVersion!==ctx.catalog.version)issues.push({code:'catalog_version_mismatch',requested:p.catalogVersion,actual:ctx.catalog.version});
  if(!session.sourceIds.length)issues.push({code:'no_enabled_source'});
  if(batch.canContinue)issues.push({code:'event_limit'});
  for(const w of session.warnings)if(w.code==='aperture_clipping')issues.push({...w,severity:'review'});
  const last=new Map(),edges=new Set();
  for(const seg of session.segments){
    const branches=seg.branchPath||JSON.parse(seg.lineageKey||'[]').slice(1),from=last.get(seg.branchId)||branches.at(-1)?.instanceId||seg.sourceId;
    if(seg.hitInstanceId){edges.add(JSON.stringify([from,seg.hitInstanceId]));last.set(seg.branchId,seg.hitInstanceId);}
  }
  for(const e of p.layout.planningConnections||[])if(!edges.has(JSON.stringify([e.from,e.to])))issues.push({code:'missing_optical_connection',instanceIds:[e.from,e.to]});
  const wishes=layout.instances.filter(i=>i.placeholder).map(i=>i.wishSpec);
  // Recheck the actual light at a reviewed port, including projects loaded from disk.
  const pendingCAD=wishes.map(w=>w.wishId);
  for(const instance of layout.instances){
    const kit=kits.get(instance.kitId),review=kit?.selectionReview;
    if(!review)continue;
    const lines=new Set(session.segments.filter(s=>s.hitInstanceId===instance.id||s.sourceId===instance.id&&!s.branchPath?.length)
      .map(s=>s.beam.wavelengthNm));
    if([...lines].some(w=>!review.nominalWavelengthsNm.includes(w))||(review.singleWavelengthOnly&&lines.size>1)){
      issues.push({code:'unreviewed_fiber_wavelength',instanceId:instance.id,wavelengthsNm:[...lines]});
    }
    if(kit.capabilities?.vendorCADIncluded===false)pendingCAD.push(instance.id);
    session.warnings.push({code:'fiber_port_engineering_review',instanceId:instance.id,
      message:'单线分别调焦。须核实原厂几何、尾纤与调焦空间，反向耦合和保偏性能未实测。'});
  }
  const report={format:'hksop-verification-v1',catalogVersion:ctx.catalog.version,catalogSha256:ctx.slim.catalogSha256,
    valid:issues.length===0,scope:'Nominal optical and planar mechanical planning',manufacturing_released:false,
    pendingCAD,issues,warnings:session.warnings,
    requiredConnections:p.layout.planningConnections||[],observedConnections:[...edges].map(key=>JSON.parse(key)),
    trace:{sources:session.sourceIds,events,segments:session.segments.map(s=>({from:s.from,to:s.to,sourceId:s.sourceId,branchId:s.branchId,hitInstanceId:s.hitInstanceId,axisHeightMm:s.beam.axisHeightMm,...(s.from3D?{from3D:s.from3D,to3D:s.to3D}:{})})),
      endpoints:session.completed.map(e=>({branchId:e.branchId,reason:e.reason,powerMw:e.powerMw,direction:e.direction}))}};
  return {p,layout,kits,mechanical,report,wishes};
}
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function preview(checked,ctx){
  const {p,layout,kits,mechanical,report}=checked,w=layout.board.widthMm,h=layout.board.heightMm;
  const bad=new Set(report.issues.flatMap(x=>x.instanceIds||[x.instanceId])),plateFor=i=>layout.subBoards?.find(b=>b.id===i.boardId);
  const svg=['<svg xmlns="http://www.w3.org/2000/svg" viewBox="-10 -10 '+(w+20)+' '+(h+20)+'">','<title>'+escape(p.metadata.name)+'</title>'];
  const poly=(points,color,stroke)=>'<polygon points="'+points.map(q=>q.xMm.toFixed(3)+','+(h-q.yMm).toFixed(3)).join(' ')+'" fill="'+color+'" stroke="'+stroke+'" stroke-width="1"/>';
  svg.push(poly(ctx.B.outline(layout.board,ctx.catalog),'#edf1f3','#586875'));
  for(const hole of ctx.B.cutouts(layout.board,ctx.catalog))svg.push(poly(hole,'white','#586875'));
  for(const plate of layout.subBoards||[]){
    const outline=ctx.B.outline(plate.board,ctx.catalog).map(p=>G.transform(p,plate));
    svg.push('<g><title>'+escape(plate.name||plate.id)+'</title>'+poly(outline,bad.has(plate.id)?'#f6a69d':'#ced9e0','#687892'));
    for(const hole of ctx.B.cutouts(plate.board,ctx.catalog))svg.push(poly(hole.map(p=>G.transform(p,plate)),'#edf1f3','#687892'));
    svg.push('</g>');
  }
  for(const i of layout.instances){
    const plate=plateFor(i),color=bad.has(i.id)?'#f6a69d':i.placeholder?'#f8d483':'#a9bdcc',wld=mechanical.worlds.get(i.id);
    svg.push('<g><title>'+escape(i.id+' · '+kits.get(i.kitId).name)+'</title>');
    for(const points of wld.polygons)svg.push(poly(plate?points.map(v=>G.transform(v,plate)):points,color,bad.has(i.id)?'#ba2417':'#41566b'));
    svg.push('</g>');
  }
  for(const s of report.trace.segments)svg.push('<line x1="'+s.from.x+'" y1="'+(h-s.from.y)+'" x2="'+s.to.x+'" y2="'+(h-s.to.y)+'" stroke="#008d55" stroke-width="1.8"/>');
  for(const i of layout.instances){
    const p=plateFor(i)?G.transform(i,plateFor(i)):i;svg.push('<text x="'+(p.xMm+3)+'" y="'+(h-p.yMm-3)+'" font-family="sans-serif" font-size="6" fill="#243744">'+escape(i.id)+'</text>');
  }
  svg.push('</svg>');return svg.join('\n')+'\n';
}
function bill(checked,ctx){
  const counts=new Map(),slots=[];
  function add(kid,qty,instance){
    const kit=ctx.kits.get(kid);if(!kit)throw Error('Unknown BOM kit '+kid);
    const selected=new Map();
    for(const s of kit.opticalSlots||[]){
      const key=(instance?.id||'module:'+kid)+'::'+s.id,o=checked.p.optical[key];
      if(o){
        const quantity=qty*(s.quantity||1);
        slots.push({...o,target:key,quantity});
        if(s.replacesComponentId && (o.inserted===false||o.model?.trim())){
          selected.set(s.replacesComponentId,(selected.get(s.replacesComponentId)||0)+quantity);
        }
      }
    }
    for(const line of kit.components){
      const supplied=line.quantity*qty-(selected.get(line.componentId)||0);
      if(supplied<0)throw Error('Optical selection exceeds original BOM quantity: '+line.componentId);
      const id=instance?.universalPostSelection?.[line.componentId]||line.componentId;
      if(supplied)counts.set(id,(counts.get(id)||0)+supplied);
    }
  }
  for(const n of checked.p.layout.instances)if(!n.placeholder)add(n.kitId,1,n);
  for(const [kit,qty] of checked.p.moduleQuantities)add(kit,qty);
  for(const plate of checked.p.layout.subBoards||[])if(plate.stageMotion)add(plate.stageMotion.moduleId,1);
  for(const b of [checked.p.layout.board,...(checked.p.layout.subBoards||[]).map(p=>p.board)]){
    if(!b.registeredBoardId)continue;
    const current=ctx.catalog.registeredBoards.find(r=>r.id===b.registeredBoardId);
    const definition=[current,...(current?.projectRevisions||[])].find(r=>r?.revision===b.registeredBoardRevision);
    for(const line of definition?.includedComponents||[])counts.set(line.componentId,(counts.get(line.componentId)||0)+line.quantity);
  }
  return {format:'hksop-planning-bom-v1',catalogVersion:ctx.catalog.version,components:[...counts].sort(([a],[b])=>a.localeCompare(b)).map(([componentId,quantity])=>({componentId,name:ctx.parts.get(componentId).name,quantity})),opticalSelections:slots,extras:checked.p.extras,pendingCustomParts:checked.wishes.map(w=>w.wishId)};
}
function wishList(wishes){
  const txt=['# Custom hardware review','',wishes.length+' pending design request(s).',''];
  for(const w of wishes){
    txt.push('## '+w.wishId+' · '+w.title,'','- [ ] Review trigger and failed standard candidates: '+w.trigger,
      '- [ ] Verify component model(s): '+(w.commercialHardware.join(', ')||'pending selection'),
      '- [ ] Check CAD datum, clear aperture, mounting holes and neighboring keepouts.','',
      '```json',encoded({whyStandardFailed:w.whyStandardFailed,opticalDatum:w.opticalDatum,envelopeBudgetMm:w.envelopeBudgetMm,mountingInterface:w.mountingInterface}).trim(),'```','');
  }
  return txt.join('\n');
}
function writeFile(file,data){
  fs.mkdirSync(path.dirname(file),{recursive:true});const temporary=fs.mkdtempSync(path.join(path.dirname(file),'.hksop-write-'));
  try{const temp=path.join(temporary,'output');fs.writeFileSync(temp,data);fs.renameSync(temp,file);}finally{fs.rmSync(temporary,{recursive:true,force:true});}
}
function exportProject(checked,ctx,dir){
  fs.mkdirSync(dir,{recursive:true});const temp=fs.mkdtempSync(path.join(dir,'.design-export-'));
  const files={'project.zzoptics.json':encoded(checked.p),'bom.json':encoded(bill(checked,ctx)),
    'custom-wishes.json':encoded({format:'hksop-custom-wishes-v1',wishes:checked.wishes}),'custom-wishes.md':wishList(checked.wishes),
    'verification.json':encoded(checked.report),'preview.svg':preview(checked,ctx)};
  try{
    for(const [name,data] of Object.entries(files))fs.writeFileSync(path.join(temp,name),data);
    const script='import pathlib,sys,zipfile\np=pathlib.Path(sys.argv[1]);files=sorted(p.iterdir());z=p/"design.zip"\nwith zipfile.ZipFile(z,"w",zipfile.ZIP_DEFLATED) as a:\n for f in files:a.write(f,f.name)\nwith zipfile.ZipFile(z) as a:assert a.testzip() is None';
    cp.execFileSync(process.env.HKSOP_PYTHON||'python3',['-c',script,temp]);
    for(const name of [...Object.keys(files),'design.zip'])fs.renameSync(path.join(temp,name),path.join(dir,name));
  }finally{fs.rmSync(temp,{recursive:true,force:true});}
  return {directory:path.resolve(dir),archive:path.resolve(dir,'design.zip'),valid:checked.report.valid,pendingCAD:checked.report.pendingCAD};
}
function main(){
  const [action,input,flag,output]=process.argv.slice(2),v=JSON.parse(fs.readFileSync(input==='-'?0:input,'utf8')),ctx=context();
  if(output&&input!=='-'&&path.resolve(output)===path.resolve(input))throw Error('Input and output paths must differ');
  let result;
  if(action==='resolve'){
    const layout=v.layout||newLayout(v.board,ctx);result=choose(v.node||v,layout,ctx);
  }else if(action==='compose')result=compose(v,ctx);
  else{
    const checked=inspectProject(v,ctx);
    if(action==='verify'){result=checked.report;if(!result.valid)process.exitCode=1;}
    else if(action==='preview')result=preview(checked,ctx);
    else if(action==='export'){
      if(!output)throw Error('Export requires --output DIRECTORY');
      if(!checked.report.valid){
        process.stderr.write(encoded(checked.report));process.exitCode=1;return;
      }
      result=exportProject(checked,ctx,output);
    }
    else throw Error('Unknown design command');
  }
  const data=typeof result==='string'?result:encoded(result);
  if(output&&action!=='export')writeFile(output,data);else process.stdout.write(data);
}
if(require.main===module){try{main();}catch(e){process.stderr.write(encoded({ok:false,error:e.message}));process.exitCode=2;}}
module.exports={context,compose,inspectProject,preview,bill,extensionId};
