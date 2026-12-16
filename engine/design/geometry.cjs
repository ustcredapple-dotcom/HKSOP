'use strict';
const EPS=1e-5;
const wrap=(a,period=360)=>((a%period)+period)%period;
const same=(a,b,period=360)=>Math.abs(wrap(a-b+period/2,period)-period/2)<EPS;
const rad=d=>d*Math.PI/180;
function rotate(p,angle){
  const c=Math.cos(rad(angle)),s=Math.sin(rad(angle));
  return {xMm:c*p.xMm-s*p.yMm,yMm:s*p.xMm+c*p.yMm};
}
function transform(p,i){
  const q=rotate(p,i.rotationDeg||0);
  return {xMm:q.xMm+i.xMm,yMm:q.yMm+i.yMm};
}
function normalFor(input,output){
  const x=Math.cos(rad(output))-Math.cos(rad(input)),y=Math.sin(rad(output))-Math.sin(rad(input));
  if(Math.hypot(x,y)<EPS)throw Error('A reflecting surface requires distinct incident and outgoing directions');
  return wrap(Math.atan2(y,x)*180/Math.PI);
}
function poses(row,n){
  const rots=[0,90,180,270],p=row.primitive;
  if(p==='mirror'){
    if(!Number.isFinite(row.opticalFrontNormalDeg))return [];
    const target=normalFor(n.inDirDeg,n.outDirDeg);
    return rots.filter(r=>same(r+row.opticalFrontNormalDeg,target)).map(rotationDeg=>({rotationDeg}));
  }
  if(p==='beamsplitter'){
    const local=row.pbsDiagonalAngleLocalDeg;
    if(!Number.isFinite(local)||!row.openPortsLocalDeg)return [];
    const diagonal=n.worldDiagonalAngleDeg??wrap(normalFor(n.inDirDeg,n.reflectDirDeg)+90,180);
    const reflected=wrap(2*diagonal-n.inDirDeg);
    if(n.reflectDirDeg!==undefined&&!same(reflected,n.reflectDirDeg))throw Error('Conflicting world diagonal and reflected direction');
    return rots.filter(r=>same(r+local,diagonal,180)&&[n.inDirDeg+180,n.inDirDeg,reflected].every(d=>row.openPortsLocalDeg.some(port=>same(port+r,d))))
      .map(rotationDeg=>({rotationDeg,worldDiagonalAngleDeg:wrap(diagonal,180)}));
  }
  if(p==='height_shift'){
    const [input,output]=row.foldDirectionsLocalDeg;
    return rots.filter(r=>(!Number.isFinite(n.inDirDeg)||same(r+input,n.inDirDeg))&&
      (!Number.isFinite(n.outDirDeg)||same(r+output,n.outDirDeg))).map(rotationDeg=>({rotationDeg}));
  }
  if(p==='source'&&Number.isFinite(n.outDirDeg) || p==='fiber_port'&&(Number.isFinite(n.outDirDeg)||Number.isFinite(n.inDirDeg))){
    if(!Number.isFinite(row.portDirectionLocalDeg))return [];
    const direction=n.outDirDeg??(n.inDirDeg+180);
    return rots.filter(r=>same(r+row.portDirectionLocalDeg,direction)).map(rotationDeg=>({rotationDeg}));
  }
  if(['waveplate','lens_filter'].includes(p) && Number.isFinite(n.inDirDeg)&&Number.isFinite(row.opticalSurfaceAngleDeg))return rots.filter(r=>same(r+row.opticalSurfaceAngleDeg-90,n.inDirDeg,180)).map(rotationDeg=>({rotationDeg}));
  return rots.map(rotationDeg=>({rotationDeg}));
}
function holeStatus(i,g,board,catalog,boards){
  const offsets=g.mountingHoleOffsetsMm||[], required=g.minimumAlignedMountingHoles??offsets.length;
  const available=boards.holes(board,catalog).filter(h=>h.type==='thread'&&h.thread==='M6x1.0'&&!(board.mountingHoles||[]).some(f=>h.holeId?f.holeId===h.holeId:f.rowIndex===h.rowIndex&&f.columnIndex===h.columnIndex));
  const points=offsets.map(p=>transform(p,i));
  const aligned=points.filter(p=>available.some(h=>Math.hypot(h.xMm-p.xMm,h.yMm-p.yMm)<=EPS));
  return {aligned,required,points,available};
}
function canSnap(i,g,board,ctx,tolerance){
  const status=holeStatus(i,g,board,ctx.catalog,ctx.B);
  if(!status.required||status.aligned.length>=status.required)return i;
  const deltas=new Map();
  for(const p of status.points)for(const h of status.available){
    const dx=h.xMm-p.xMm,dy=h.yMm-p.yMm,d=Math.hypot(dx,dy);
    if(d<=tolerance+EPS)deltas.set(dx.toFixed(6)+','+dy.toFixed(6),{dx,dy,d});
  }
  for(const v of [...deltas.values()].sort((a,b)=>a.d-b.d||a.dx-b.dx||a.dy-b.dy)){
    const posed={...i,xMm:i.xMm+v.dx,yMm:i.yMm+v.dy};
    if(holeStatus(posed,g,board,ctx.catalog,ctx.B).aligned.length>=status.required)return posed;
  }
  return null;
}
// Integrate polygon overlap by horizontal strips. Edge intersections delimit strips in
// which the interval endpoints are linear, so the midpoint rule is exact within each strip.
function overlapArea(A,B){
  const edges=polys=>polys.flatMap(poly=>poly.map((a,i)=>[a,poly[(i+1)%poly.length]]));
  const left=edges(A),right=edges(B),all=[...left,...right];
  const ys=new Set(all.map(([a])=>a.yMm));
  function crossing([a,b],[c,d]){
    if(Math.max(a.xMm,b.xMm)<Math.min(c.xMm,d.xMm)||Math.max(c.xMm,d.xMm)<Math.min(a.xMm,b.xMm))return;
    const u=[b.xMm-a.xMm,b.yMm-a.yMm],v=[d.xMm-c.xMm,d.yMm-c.yMm],w=[c.xMm-a.xMm,c.yMm-a.yMm],cross=(p,q)=>p[0]*q[1]-p[1]*q[0],den=cross(u,v);
    if(Math.abs(den)<1e-12)return;
    const t=cross(w,v)/den,h=cross(w,u)/den;
    if(t>0&&t<1&&h>0&&h<1)ys.add(a.yMm+t*u[1]);
  }
  for(const a of left)for(const b of right)crossing(a,b);
  for(const group of [A,B]){
    for(let i=1;i<group.length;i++)for(const a of edges([group[i]]))for(const b of edges(group.slice(0,i)))crossing(a,b);
  }
  function spans(polys,y){
    const intervals=[];
    for(const poly of polys){
      const xs=[];
      for(let i=0;i<poly.length;i++){
        const a=poly[i],b=poly[(i+1)%poly.length];
        if((a.yMm>y)!==(b.yMm>y))xs.push(a.xMm+(b.xMm-a.xMm)*(y-a.yMm)/(b.yMm-a.yMm));
      }
      xs.sort((a,b)=>a-b);
      for(let i=0;i+1<xs.length;i+=2)intervals.push([xs[i],xs[i+1]]);
    }
    const union=[];
    for(const [a,b] of intervals.sort((x,y)=>x[0]-y[0])){
      if(union.length&&a<=union.at(-1)[1])union.at(-1)[1]=Math.max(union.at(-1)[1],b);
      else union.push([a,b]);
    }
    return union;
  }
  const cuts=[...ys].sort((a,b)=>a-b);let area=0;
  for(let j=1;j<cuts.length;j++){
    const height=cuts[j]-cuts[j-1],y=cuts[j]-height/2;
    for(const [a,b] of spans(A,y))for(const [c,d] of spans(B,y))area+=height*Math.max(0,Math.min(b,d)-Math.max(a,c));
  }
  return Math.round(area*1e6)/1e6;
}
function inspect(layout,kits,ctx,measure=true){
  const problems=[],holesByBoard=new Map(),worlds=new Map(),groups=new Map();
  for(const i of layout.instances){
    const id=i.boardId||'base';if(!groups.has(id))groups.set(id,[]);groups.get(id).push(i);
  }
  for(const [boardId,instances] of groups){
    const board=boardId==='base'?layout.board:layout.subBoards?.find(p=>p.id===boardId)?.board;
    if(!board)throw Error('Unknown mounting board '+boardId);
    const occupied=new Map();holesByBoard.set(boardId,occupied);
    const engine=new ctx.Collision({kits}),pairs=engine.update(instances).pairs;
    for(const [a,b] of pairs){
      const wa=engine.world(instances.find(i=>i.id===a)),wb=engine.world(instances.find(i=>i.id===b));
      problems.push({code:'collision',instanceIds:[a,b],...(measure?{projectedOverlapMm2:overlapArea(wa.polygons,wb.polygons)}:{})});
    }
    for(const i of instances){
      const kit=kits.get(i.kitId),g=kit.layout,w=engine.world(i);worlds.set(i.id,w);
      const h=holeStatus(i,g,board,ctx.catalog,ctx.B), reference=ctx.Manual.reference(g);
      const partial=ctx.B.partialMountingMinimum(g), bounds=g.baseBoundsMm||g.collisionBoundsMm;
      const base=g.basePolygonsMm?.length?g.basePolygonsMm:bounds?[[
        {xMm:bounds.xMin,yMm:bounds.yMin},{xMm:bounds.xMax,yMm:bounds.yMin},
        {xMm:bounds.xMax,yMm:bounds.yMax},{xMm:bounds.xMin,yMm:bounds.yMax}]]:[];
      const table=boardId==='base'&&layout.baseMode==='table';
      if(!table && !(partial&&h.aligned.length>=partial) && base.some(poly=>!ctx.B.containsPolygon(board,poly.map(p=>transform(p,i)),ctx.catalog))){
        problems.push({code:'board_edge',instanceIds:[i.id],localBaseBoundsMm:bounds});
      }
      if(reference){
        if(ctx.Manual.acceptedHeight(i,g)===null)problems.push({code:'manual_mount_unconfirmed',instanceIds:[i.id]});
        if(!table&&!ctx.B.isHole(board,transform(reference,i),ctx.catalog))problems.push({code:'source_reference_off_grid',instanceIds:[i.id]});
      }else if(!h.points.length)problems.push({code:'mounting_unconfirmed',instanceIds:[i.id]});
      if(h.aligned.length<h.required)problems.push({code:'mounting_holes',instanceIds:[i.id],aligned:h.aligned.length,required:h.required,points:h.points});
      for(const p of h.aligned){
        const key=p.xMm.toFixed(4)+','+p.yMm.toFixed(4);
        if(occupied.has(key))problems.push({code:'hole_conflict',instanceIds:[occupied.get(key),i.id],holeMm:p});
        else occupied.set(key,i.id);
      }
    }
  }
  const plates=layout.subBoards||[];
  if(plates.length){
    const global=layout.instances.map(i=>ctx.Stack.globalInstance(i,plates));
    const owners=new Map(layout.instances.map(i=>[i.id,i.boardId||null]));
    const engine=new ctx.Collision({kits}),pairs=engine.update(global).pairs,byId=new Map(global.map(i=>[i.id,i]));
    for(const [a,b] of pairs)if(owners.get(a)!==owners.get(b)){
      const left=engine.world(byId.get(a)),right=engine.world(byId.get(b));
      problems.push({code:'collision',instanceIds:[a,b],scope:'cross-board projection',...(measure?{projectedOverlapMm2:overlapArea(left.polygons,right.polygons)}:{})});
    }
    const regions=plates.map(p=>ctx.B.region(p.board,p,ctx.catalog));
    plates.forEach((p,index)=>{
      for(let j=0;j<index;j++)if(ctx.B.overlaps(regions[index],regions[j])){
        problems.push({code:'subboard_collision',instanceIds:[p.id,plates[j].id]});
      }
      for(const i of global.filter(v=>!owners.get(v.id))){
        if(engine.world(i).polygons.some(poly=>ctx.B.overlaps({outer:poly,cuts:[]},regions[index])))problems.push({code:'subboard_collision',instanceIds:[i.id,p.id]});
      }
    });
  }
  for(const plate of plates){
    if(plate.stageMotion){
      const status=ctx.S.mountingStatus(layout,plate,ctx.catalog);
      if(status.usableCount<status.requiredCount)problems.push({code:'stage_mounting_holes',instanceIds:[plate.id],status});
    }
    const corners=ctx.B.outline(plate.board,ctx.catalog).map(q=>transform(q,plate));
    if(layout.baseMode!=='table'&&!ctx.B.containsPolygon(layout.board,corners,ctx.catalog))problems.push({code:'subboard_edge',instanceIds:[plate.id]});
  }
  return {problems,worlds};
}
module.exports={wrap,same,rotate,transform,normalFor,poses,canSnap,inspect};
