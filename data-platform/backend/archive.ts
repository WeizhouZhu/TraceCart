import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";

let current:string|undefined;
const valid = (id:string)=>/^[a-f0-9-]{36}$/.test(id);
export async function startArchive(root:string) {
  if (current) return {jobId:current};
  const jobId=current=randomUUID();
  const dir=path.join(root,"research-"+jobId);
  try {
    await mkdir(dir,{mode:0o700});
    const child=spawn("python3",["deploy/session-archive.py",dir],{stdio:["ignore","ignore","inherit"]});
    const finish=()=>{ if(current===jobId) current=undefined; };
    child.once("error",finish);
    child.once("close",finish);
    return {jobId};
  } catch(error) {current=undefined; throw error;}
}

export async function archiveStatus(root:string,jobId:string) {
  if (!valid(jobId)) return {failed:true};
  const dir=path.join(root,"research-"+jobId);
  const file=await stat(path.join(dir,"sessions.tar")).catch(()=>null);
  if(file && Date.now()-file.mtimeMs<86400000) return {archive:{
    name:"tracecart-"+jobId+".tar",url:"/api/admin/files/"+jobId+"/sessions.tar",bytes:file.size
  }};
  if (current!==jobId) return {failed:true};
  const progress=await readFile(path.join(dir,"progress.json"),"utf8").catch(()=>"{}");
  return {jobId,...JSON.parse(progress)};
}

export async function downloadArchive(root:string,id:string,file:string,req:FastifyRequest,reply:FastifyReply) {
  const {archive}=await archiveStatus(root,id);
  if (!archive || file!=="sessions.tar") return reply.code(404).send({message:"归档不存在或已过期"});
  const size=archive.bytes;
  let start=0,end=size-1;
  reply.header("Accept-Ranges","bytes").header("Cache-Control","private,no-store");
  if(req.headers.range){
    const m=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if(m?.[1]) {start=Number(m[1]);end=m[2]?Math.min(end,Number(m[2])):end;}
    else if(m?.[2]) start=Math.max(0,size-Number(m[2]));
    else start=size;
    if(start>end) return reply.code(416).header("Content-Range","bytes */"+size).send();
    reply.code(206).header("Content-Range",`bytes ${start}-${end}/${size}`);
  }
  return reply.type("application/x-tar").header("Content-Length",end-start+1)
    .header("Content-Disposition",`attachment; filename="${archive.name}"`)
    .send(createReadStream(path.join(root,"research-"+id,file),{start,end}));
}
