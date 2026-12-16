/* Project-local provisional hardware. The generated kit key exists only in memory. */
(function(root, factory) {
  const api=factory();
  if (typeof module==='object' && module.exports) module.exports=api;
  root.HKSOPPlanning=api;
})(globalThis, function() {
  'use strict';
  const clone=v=>JSON.parse(JSON.stringify(v));
  const finite=Number.isFinite;
  const identifier=v=>typeof v==='string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(v);
  const triggers=['nonstandard_height','collision','nonorthogonal','unregistered_hardware','compound_motion','custom_board','standard_gap'];
  function validate(raw) {
    const n=clone(raw), w=n.wishSpec, b=n.envelopeBudgetMm, d=n.opticalDatum;
    if(n.placeholder!==true || !identifier(n.id) || !identifier(n.wishId) ||
       !w || w.wishId!==n.wishId || !triggers.includes(w.trigger) || !w.kind || !w.title ||
       !w.whyStandardFailed || !Array.isArray(w.commercialHardware)) throw Error('Invalid placeholder or WishSpec');
    if(![n.xMm,n.yMm,n.nominalAxisHeightMm,n.rotationDeg??0].every(finite) ||
       ![0,90,180,270].includes(n.rotationDeg??0) || n.nominalAxisHeightMm<=0) throw Error('Invalid placeholder pose');
    if(!b || ![b.xMin,b.xMax,b.yMin,b.yMax].every(finite) || b.xMax<=b.xMin || b.yMax<=b.yMin ||
       !Array.isArray(b.keepoutNeighbors) || !d || !w.mountingInterface ||
       !Array.isArray(w.mountingInterface.holeOffsetsMm) || w.mountingInterface.holeOffsetsMm.some(h=>!finite(h.xMm)||!finite(h.yMm)) ||
       !Array.isArray(w.mountingInterface.degreesOfFreedom)) throw Error('Invalid wish envelope or mounting interface');
    if(!Array.isArray(d.portDirectionsDeg) || !d.portDirectionsDeg.every(finite) || !finite(d.clearApertureMm) || d.clearApertureMm<=0) throw Error('Invalid provisional optical ports or aperture');
    if(!['mirror','pbs','source','lens','waveplate','empty','unsupported','coupler'].includes(d.opticalType)) throw Error('Invalid provisional optical type');
    if(d.opticalType==='mirror'&&!finite(d.worldFrontNormalDeg) || d.opticalType==='pbs'&&!finite(d.worldDiagonalAngleDeg)) throw Error('Provisional optic lacks a directed datum');
    if(JSON.stringify(w.envelopeBudgetMm)!==JSON.stringify(b) || JSON.stringify(w.opticalDatum)!==JSON.stringify(d)) throw Error('Wish and placeholder geometry disagree');
    const key='planning-wish-'+n.wishId;
    if(n.kitId!==undefined && n.kitId!==key)throw Error('A placeholder cannot claim a registered kit');
    delete n.kitId;
    n.rotationDeg??=0;
    const turn=((n.rotationDeg-(n.datumRotationDeg??0))%360+360)%360;
    const wrap=(angle,period=360)=>((angle%period)+period)%period;
    if(turn){
      d.portDirectionsDeg=d.portDirectionsDeg.map(a=>wrap(a+turn));
      if(finite(d.worldFrontNormalDeg))d.worldFrontNormalDeg=wrap(d.worldFrontNormalDeg+turn);
      if(finite(d.worldDiagonalAngleDeg))d.worldDiagonalAngleDeg=wrap(d.worldDiagonalAngleDeg+turn,180);
    }
    n.datumRotationDeg=n.rotationDeg;
    if(!n.boardId)d.worldCenterMm={x:n.xMm,y:n.yMm,z:n.nominalAxisHeightMm+(n.elevationMm||0)};
    w.opticalDatum=clone(d);
    return n;
  }
  function materialize(layout,kits) {
    const result=clone(layout);
    for(const item of result.instances){
      if(!item.placeholder)continue;
      const n=validate(item), b=n.envelopeBudgetMm, d=n.opticalDatum, key='planning-wish-'+n.wishId;
      const width=b.xMax-b.xMin, height=b.yMax-b.yMin;
      const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="2" y="2" width="96" height="96" rx="4" fill="#ffefc2" stroke="#975e08" stroke-dasharray="7 3"/><text x="50" y="55" text-anchor="middle" font-size="13">CAD pending</text></svg>';
      const g={widthMm:width,heightMm:height,anchorXMm:-b.xMin,anchorYMm:b.yMax,
        baseBoundsMm:b,collisionBoundsMm:b,topViewUrl:'data:image/svg+xml,'+encodeURIComponent(svg),
        opticalAxisHeightMm:n.nominalAxisHeightMm,opticalCenterMm:{xMm:0,yMm:0},opticalType:d.opticalType,
        opticalClearApertureMm:d.clearApertureMm,placementAllowed:true,
        mountingHoleOffsetsMm:n.wishSpec.mountingInterface.holeOffsetsMm,opticalDatumVerified:true};
      if(d.opticalType==='mirror')Object.assign(g,{opticalFrontNormalDeg:d.worldFrontNormalDeg-n.rotationDeg,opticalBackfaceBlocking:true,opticalSurfaceAngleDeg:d.worldFrontNormalDeg-n.rotationDeg-90});
      if(d.opticalType==='pbs')Object.assign(g,{pbsDiagonalAngleLocalDeg:d.worldDiagonalAngleDeg-n.rotationDeg,openPortsLocalDeg:d.portDirectionsDeg.map(a=>a-n.rotationDeg),idealSplitterPlanning:true,beamSplitterKind:d.kind||'pbs'});
      const existing=kits.get(key);
      if(existing && !existing.placeholder)throw Error('Provisional key conflicts with the catalog');
      kits.set(key,{id:key,placeholder:true,name:n.wishSpec.title,category:'planning',components:[],opticalSlots:[],layout:g});
      Object.assign(item,n,{kitId:key});
    }
    return result;
  }
  return {validate,materialize,triggers};
});
