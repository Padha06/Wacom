function SignaturePad(canvas, opts) {
  opts = opts || {};
  var ctx = canvas.getContext('2d');
  var strokes = [], current = null, activePointer = null;
  function rect() { return canvas.getBoundingClientRect(); }
  function point(event) {
    var r = rect();
    return { x: Math.max(0, Math.min(1, (event.clientX-r.left)/(r.width||1))), y: Math.max(0, Math.min(1, (event.clientY-r.top)/(r.height||1))) };
  }
  function draw(stroke) {
    if (!stroke.length) return;
    var r=rect();
    ctx.beginPath();
    ctx.moveTo(stroke[0].x*r.width,stroke[0].y*r.height);
    if(stroke.length===1) ctx.lineTo(stroke[0].x*r.width+0.1,stroke[0].y*r.height+0.1);
    else for(var i=1;i<stroke.length;i++) ctx.lineTo(stroke[i].x*r.width,stroke[i].y*r.height);
    ctx.stroke();
  }
  function redraw() {
    var r=rect(); ctx.clearRect(0,0,r.width,r.height);
    strokes.forEach(draw);
  }
  function resize() {
    var r=rect(), dpr=window.devicePixelRatio||1;
    canvas.width=Math.max(1,Math.round(r.width*dpr));
    canvas.height=Math.max(1,Math.round(r.height*dpr));
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.lineWidth=opts.lineWidth||2.5;
    ctx.lineCap='round'; ctx.lineJoin='round'; ctx.strokeStyle=opts.color||'#122039';
    redraw();
  }
  canvas.addEventListener('pointerdown',function(event){
    if(activePointer!==null || (event.pointerType==='mouse' && event.button!==0)) return;
    event.preventDefault(); activePointer=event.pointerId; canvas.setPointerCapture(event.pointerId);
    current=[point(event)]; strokes.push(current); redraw();
  });
  canvas.addEventListener('pointermove',function(event){
    if(event.pointerId!==activePointer || !current) return;
    current.push(point(event)); redraw();
  });
  function finish(event) {
    if(event.pointerId!==activePointer || !current) return;
    current.push(point(event)); redraw();
    var r=rect();
    if(opts.onStrokeEnd) opts.onStrokeEnd(current.map(function(p){return {x:p.x*r.width,y:p.y*r.height};}));
    current=null; activePointer=null;
  }
  canvas.addEventListener('pointerup',finish);
  canvas.addEventListener('pointercancel',finish);
  this.clear=function(){strokes=[];current=null;activePointer=null;redraw();};
  this.resize=resize;
  this.dataUrl=function(){return canvas.toDataURL('image/png');};
  this.isEmpty=function(){return strokes.length===0;};
}

function ScaleCanvas(canvas) {
  var ctx = canvas.getContext('2d');

  function resize() {
    var rect = canvas.getBoundingClientRect();
    var dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#000000';
  }

  function drawStroke(points) {
    if (!points || points.length < 2) return;
    var rect = canvas.getBoundingClientRect();
    ctx.beginPath();
    ctx.moveTo(points[0].x * rect.width, points[0].y * rect.height);
    for (var i = 1; i < points.length; i++) {
      ctx.lineTo(points[i].x * rect.width, points[i].y * rect.height);
    }
    ctx.stroke();
  }

  this.resize = resize;
  this.drawStroke = drawStroke;
  this.clear = function () {
    var rect = canvas.getBoundingClientRect();
    ctx.clearRect(0, 0, rect.width, rect.height);
  };
}