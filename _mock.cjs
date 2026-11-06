const http=require('http');
http.createServer((req,res)=>{
  if(req.method!=='POST'||!(req.url||'').endsWith('/chat/completions')){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  const c=(d,f=null)=>`data: ${JSON.stringify({id:'m',object:'chat.completion.chunk',created:1,model:'deepseek-flash',choices:[{index:0,delta:d,finish_reason:f}]})}\n\n`;
  res.write(c({content:'CLI-OK'})); res.write(c({},'stop')); res.end('data: [DONE]\n\n');
}).listen(18765,'127.0.0.1',()=>console.log('MOCK_READY'));
