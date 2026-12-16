'use strict';
const G=require('./geometry.cjs');
const Planning=require('./planning-placeholder.js');
const finite=Number.isFinite;
const clean=s=>String(s).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const holeSquare=r=>[-r,r].flatMap(xMm=>[-r,r].map(yMm=>({xMm,yMm})));
function wish(n,trigger,evidence,layout,ctx){
  const wishId=n.wishId||'WISH-'+String(layout.instances.filter(i=>i.placeholder).length+1).padStart(3,'0');
  const height=n.nominalAxisHeightMm??n.outputHeightMm??62.5, pitch=layout.board.pitchMm;
  const cost=n.envelopeBudgetMm||{xMin:-pitch*.68,xMax:pitch*.68,yMin:-pitch*.68,yMax:pitch*.68};
  const kits=new Map(ctx.kits),live=Planning.materialize(layout,kits),engine=new ctx.Collision({kits});
  const neighbors=live.instances.map(i=>{
    const world=i.boardId?ctx.Stack.globalInstance(i,layout.subBoards||[]):i,b=engine.world(world).bounds;
    const dx=Math.max(0,b.xMin-n.xMm-cost.xMax,n.xMm+cost.xMin-b.xMax);
    const dy=Math.max(0,b.yMin-n.yMm-cost.yMax,n.yMm+cost.yMin-b.yMax);
    return {instanceId:i.id,boundsMm:b,minimumBoxGapMm:Math.hypot(dx,dy)};
  }).sort((a,b)=>a.minimumBoxGapMm-b.minimumBoxGapMm).slice(0,4);
  const envelopeBudgetMm={...cost,keepoutNeighbors:cost.keepoutNeighbors||neighbors};
  const mountingInterface={holeOffsetsMm:holeSquare(pitch/2),degreesOfFreedom:n.degreesOfFreedom||[],...n.mountingInterface};
  const type=n.opticalDatum?.opticalType||({mirror:'mirror',beamsplitter:'pbs',source:'source',waveplate:'waveplate',lens_filter:'lens',fiber_port:'coupler'})[n.primitive]||'unsupported';
  const input=n.inDirDeg??0,output=n.outDirDeg??n.reflectDirDeg??(finite(n.worldDiagonalAngleDeg)?G.wrap(2*n.worldDiagonalAngleDeg-input):input);
  const opticalDatum={opticalType:type,portDirectionsDeg:type==='source'?[output]:[G.wrap(input+180),G.wrap(output),...(type==='pbs'?[G.wrap(input)]:[])],
    clearApertureMm:n.clearApertureMm??n.optics?.clearApertureMm??Math.min(10,(cost.xMax-cost.xMin)/2),nominalAxisHeightMm:height,
    worldCenterMm:{x:n.xMm,y:n.yMm,z:height},
    ...(n.primitive==='height_shift'?{inputHeightMm:n.inputHeightMm,outputHeightMm:n.outputHeightMm}:{}),...(n.pitchDeg?{pitchDeg:n.pitchDeg}:{}),
    ...(type==='mirror'?{worldFrontNormalDeg:G.normalFor(input,output)}:{}),
    ...(type==='pbs'?{worldDiagonalAngleDeg:n.worldDiagonalAngleDeg??G.wrap(G.normalFor(input,output)+90,180),kind:n.kind||'pbs'}:{}),...n.opticalDatum};
  const w={wishId,kind:n.primitive,title:n.title||n.model||('Custom '+n.primitive),trigger,whyStandardFailed:evidence,
    commercialHardware:n.commercialHardware||[n.model].filter(Boolean),opticalDatum,envelopeBudgetMm,mountingInterface,
    planningAssumptions:{envelope:n.envelopeBudgetMm?'specified':'provisional allocation from board pitch',aperture:n.clearApertureMm||n.opticalDatum?.clearApertureMm||n.optics?.clearApertureMm?'specified':'provisional beam budget',cadStatus:'pending-review'}};
  const optics={elementType:type,inserted:true,configured:type!=='unsupported',clearApertureMm:opticalDatum.clearApertureMm,
    ...(type==='mirror'?{surfaceAngleDeg:opticalDatum.worldFrontNormalDeg-90,mirror:{mode:'ideal',samples:[]}}:{}),
    ...(type==='source'?{source:{enabled:true,directionAngleDeg:output,...n.source}}:{}),...n.optics};
  const node=Planning.validate({id:n.id,placeholder:true,wishId,primitive:n.primitive,xMm:n.xMm,yMm:n.yMm,rotationDeg:0,nominalAxisHeightMm:height,envelopeBudgetMm,opticalDatum,wishSpec:w,optics});
  return {instance:node,wishSpec:w};
}
function matching(row,n,ctx){
  const k=ctx.kits.get(row.kitId);
  if(row.primitive!==n.primitive||n.kitId&&row.kitId!==n.kitId)return false;
  for(const field of ctx.slim.primitives[n.primitive]){
    if(n[field]===undefined||['inDirDeg','outDirDeg','reflectDirDeg','worldDiagonalAngleDeg','wavelengthNm'].includes(field))continue;
    if(row.parameters[field]!==n[field])return false;
  }
  const review=k.selectionReview;
  if(review){
    // Review-only interfaces need a known operating line or an explicit part request.
    const source=n.optics?.source?.enabled?n.optics.source:null;
    const lines=[n.wavelengthNm,source?.wavelengthNm].filter(x=>x!==undefined);
    if(!lines.length&&!n.kitId&&!n.model)return false;
    if(lines.some(x=>!review.nominalWavelengthsNm.includes(x))||new Set(lines).size>1)return false;
    if(n.connector!==undefined&&n.connector!==review.connector)return false;
    if(n.nominalAxisHeightMm!==undefined&&n.nominalAxisHeightMm!==row.opticalAxisHeightMm)return false;
    if(source?.beamDiameterMm>=row.clearApertureMm||n.optics?.clearApertureMm>row.clearApertureMm)return false;
  }
  if(n.model||n.vendor){
    const parts=k.components.map(r=>ctx.parts.get(r.componentId)).filter(Boolean);
    const descriptions=[k.id,k.name,...parts.flatMap(p=>[p.id,p.model,p.manufacturer,p.supplier,p.name])].filter(Boolean).map(clean);
    if([n.model,n.vendor].filter(Boolean).some(term=>!clean(term)||!descriptions.some(s=>s.includes(clean(term)))))return false;
  }
  if(n.wavelengthNm!==undefined&&row.primitive==='source'){
    const z=row.parameters.wavelengthNm;
    if(!finite(z)||Math.abs(z-n.wavelengthNm)>(n.wavelengthToleranceNm??1))return false;
  }
  return true;
}
function choose(input,layout,ctx){
  const n={id:'inst-1',xMm:125,yMm:125,...input};
  if(!ctx.slim.primitives[n.primitive])throw Error('Unknown design primitive: '+n.primitive);
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(n.id)||![n.xMm,n.yMm].every(finite))throw Error('A node needs a unique ID and finite optical center');
  if(n.rotationDeg!==undefined||n.pbsHandedness!==undefined||n.left!==undefined||n.right!==undefined)throw Error('Specify optical port directions instead of a mount angle or handedness');
  for(const f of ['inDirDeg','reflectDirDeg','outDirDeg','worldDiagonalAngleDeg','nominalAxisHeightMm','inputHeightMm','outputHeightMm','snapToleranceMm','pitchDeg','wavelengthNm']){
    if(n[f]!==undefined&&!finite(n[f]))throw Error('Invalid '+f);
  }
  if(n.primitive==='mirror'&&![n.inDirDeg,n.outDirDeg].every(finite))throw Error('A mirror requires inDirDeg and outDirDeg');
  if(n.primitive==='beamsplitter'&&(!finite(n.inDirDeg)||!finite(n.reflectDirDeg)&&!finite(n.worldDiagonalAngleDeg)))throw Error('A splitter needs incident and reflected directions or a world diagonal');
  if(n.primitive==='height_shift'&&(!finite(n.inputHeightMm)||!finite(n.outputHeightMm)))throw Error('A periscope requires two port heights');
  const nonstandard=(code,why)=>wish(n,code,why,layout,ctx);
  if(n.customBoard && ['cutout','verticalPort','legs','waterCooling','specialMount'].some(k=>n.customBoard[k]))return nonstandard('custom_board',n.customBoard);
  if(new Set(n.degreesOfFreedom||[]).size>1 && n.integratedMotion!==false)return nonstandard('compound_motion',{requiredDegreesOfFreedom:n.degreesOfFreedom});
  const turn=n.outDirDeg??n.reflectDirDeg;
  if(n.pitchDeg || finite(turn)&&finite(n.inDirDeg)&&!G.same(turn-n.inDirDeg,0,45))return nonstandard('nonorthogonal',{inDirDeg:n.inDirDeg,outDirDeg:turn,pitchDeg:n.pitchDeg||0});
  const gap=n.primitive==='mirror'&&n.actuation==='motorized'&&ctx.slim.standardGaps[n.apertureInch];
  // A missing UMA assembly can coexist with a different curated standard mount.
  const standardOnly=gap&&n.requireStandard===true;
  if(gap&&n.commercialHardware?.join(' ').includes('UMA'))return nonstandard('standard_gap',{missingAssembly:gap,transitionAllowed:false});
  if(n.primitive==='source'&&n.customSource)return nonstandard('unregistered_hardware',{requested:n.model||'custom source',specifiedPorts:[n.outDirDeg??0]});
  let candidates=ctx.slim.kits;
  if(n.primitive==='height_shift'){
    const reciprocal=candidates.filter(r=>r.primitive==='height_shift'&&r.parameters.inputHeightMm===n.outputHeightMm&&r.parameters.outputHeightMm===n.inputHeightMm)
      .map(r=>({...r,propagation:'reverse',parameters:{...r.parameters,inputHeightMm:n.inputHeightMm,outputHeightMm:n.outputHeightMm},
        foldDirectionsLocalDeg:[G.wrap(r.foldDirectionsLocalDeg[1]+180),G.wrap(r.foldDirectionsLocalDeg[0]+180)]}));
    candidates=[...candidates,...reciprocal];
  }
  let rows=candidates.filter(r=>matching(r,n,ctx));
  if(standardOnly){
    rows=rows.filter(r=>r.tier===1&&!r.parameters.transition);
    if(!rows.length)return nonstandard('standard_gap',{missingAssembly:gap,transitionAllowed:false});
  }
  if(!rows.length){
    if(n.primitive==='height_shift')return nonstandard('nonstandard_height',{requested:[n.inputHeightMm,n.outputHeightMm],mode:n.mode,registeredMatches:0});
    if(gap)return nonstandard('standard_gap',{missingAssembly:gap});
    if(n.model||n.vendor||n.kitId||n.commercialHardware?.length||n.primitive==='source'&&n.customSource)return nonstandard('unregistered_hardware',{requested:n.model||n.kitId||n.vendor||n.commercialHardware||'custom source',selectableMatches:0});
    throw Error('No curated variant for requested parameters; specify the required hardware or geometry');
  }
  if(!n.kind&&n.primitive==='mirror')rows=rows.filter(r=>r.parameters.kind==='mirror');
  if(!n.kind&&n.primitive==='beamsplitter')rows=rows.filter(r=>r.parameters.kind==='pbs');
  rows.sort((a,b)=>a.tier-b.tier);const failures=[];
  const kits=new Map(ctx.kits),base=Planning.materialize(layout,kits);
  for(const row of rows){
    if(row.tier===2&&!n.model&&!n.vendor&&!n.kitId&&!failures.length&&!Object.keys(row.parameters).some(k=>n[k]!==undefined))continue;
    const kit=kits.get(row.kitId),g=kit.layout;
    if(!row.placementAllowed){
      if(n.primitive==='stage'||n.primitive==='macro')return {moduleKitId:kit.id,tier:row.tier,primitive:n.primitive};
      failures.push({kitId:kit.id,code:'hardware_reference_only'});continue;
    }
    const mechanicalOnly=n.primitive==='mirror'&&g.opticalType==='unsupported';
    const namedMechanicalPose=mechanicalOnly&&finite(row.opticalFrontNormalDeg)&&(n.kitId||n.model||n.vendor||n.planningScope==='mechanical')&&n.requireTraceable!==true;
    if((mechanicalOnly&&!namedMechanicalPose) || n.clearApertureMm&&row.clearApertureMm&&n.clearApertureMm>row.clearApertureMm){
      failures.push({kitId:kit.id,code:'optical_requirement',clearApertureMm:row.clearApertureMm});continue;
    }
    const poses=G.poses(row,n);
    if(!poses.length){failures.push({kitId:kit.id,code:'port_geometry',required:[n.inDirDeg,n.outDirDeg??n.reflectDirDeg]});continue;}
    for(const pose of poses){
      const offset=G.rotate(row.opticalCenterMm||{xMm:0,yMm:0},pose.rotationDeg);
      let i={id:n.id,kitId:kit.id,xMm:n.xMm-offset.xMm,yMm:n.yMm-offset.yMm,...pose};
      if(n.manualMount)Object.assign(i,ctx.Manual.normalize({...i,manualMount:n.manualMount},kit));
      if(finite(n.nominalAxisHeightMm) && n.primitive!=='height_shift'){
        const own=ctx.Manual.reference(g)?ctx.Manual.acceptedHeight(i,g):row.opticalAxisHeightMm,target=n.nominalAxisHeightMm;
        if(!finite(own)||n.primitive==='source'&&Math.abs(own-target)>.5){failures.push({kitId:kit.id,code:'height_reference',own,target});break;}
        const wanted=own+12.5*Math.round((target-own)/12.5);
        if(Math.abs(wanted-target)>.5){failures.push({kitId:kit.id,code:'height_off_grid',own,target});break;}
        const h=ctx.H.plan({board:layout.board,instances:[i]},ctx.catalog,wanted);
        if(h.issues.length){failures.push({kitId:kit.id,code:'post_selection',issues:h.issues});break;}
        i=h.layout.instances[0];
      }
      const aligned=G.canSnap(i,g,layout.board,ctx,n.snapToleranceMm??0.001);
      if(!aligned){failures.push({kitId:kit.id,code:'mounting_grid',anchorMm:[i.xMm,i.yMm],rotationDeg:i.rotationDeg});continue;}
      i=aligned;
      const conflicts=G.inspect({...base,instances:[...base.instances,i]},kits,ctx,true).problems.filter(p=>p.instanceIds.includes(i.id));
      if(conflicts.length){failures.push({kitId:kit.id,rotationDeg:i.rotationDeg,code:'interference',conflicts});continue;}
      if(n.optics)i.optics=structuredClone(n.optics);
      if(n.internalOptics)i.internalOptics=structuredClone(n.internalOptics);
      if(n.primitive==='mirror'&&g.opticalType==='mirror'&&!i.optics)i.optics={elementType:'mirror',inserted:true,configured:true,surfaceAngleDeg:g.opticalSurfaceAngleDeg,mirror:{mode:'ideal',samples:[]},...(n.clearApertureMm?{clearApertureMm:n.clearApertureMm}:{})};
      if(n.primitive==='source'&&(n.source||finite(n.outDirDeg)) && g.opticalType==='source'){
        i.optics={elementType:'source',inserted:true,configured:true,source:{...g.opticalDefaults?.source,...n.source,enabled:true,directionAngleDeg:row.portDirectionLocalDeg}};
      }
      return {kitId:kit.id,...(mechanicalOnly?{traceStatus:'requires-confirmed-optical-datum'}:{}),...(row.propagation?{propagation:row.propagation}:{}),rotationDeg:i.rotationDeg,postSelection:i.universalPostSelection||{},tier:row.tier,instance:i,...(i.worldDiagonalAngleDeg!==undefined?{worldDiagonalAngleDeg:i.worldDiagonalAngleDeg}:{}),...(gap&&(row.tier!==1||row.parameters.transition)?{transitionFor:gap}:{}),...(failures.length?{rejectedCandidates:failures}:{})};
    }
  }
  if(!failures.length)throw Error('A Tier 2 selection needs an explicit model or physical constraint');
  const codes=new Set(failures.map(x=>x.code)),trigger=codes.has('interference')||codes.has('mounting_grid')?'collision':codes.has('height_off_grid')||codes.has('post_selection')||codes.has('height_reference')?'nonstandard_height':codes.has('port_geometry')?'nonorthogonal':'unregistered_hardware';
  return nonstandard(gap?'standard_gap':trigger,{candidates:failures});
}
module.exports={choose};
