import { openCollectionDatabase } from "../research-db";
import { verifyTask } from "../task-service";

// 显式重验已有证据；不改冻结任务、来源和业务记录，不依据旧缓存判定填有效位。
const dataDir=process.env.TRACECART_DATA_DIR;
if(!dataDir)throw Error("TRACECART_DATA_DIR required");
const research=openCollectionDatabase(dataDir);
const result={checked:0,valid:0,invalid:0,errors:[] as Array<{taskId:string;message:string}>};
try {
  for(const task of research.collection.listTasks()) {
    try {
      const valid=research.collection.transaction(()=>{
        research.collection.saveVerdict(verifyTask(task,research.collection.records(task.id)));
        return research.collection.db.prepare("SELECT is_valid FROM tasks WHERE id=?").get(task.id)?.is_valid===1;
      });
      result.checked++;if(valid)result.valid++;else result.invalid++;
    }catch(error){result.errors.push({taskId:task.id,message:error instanceof Error?error.name:"Error"});}
  }
  process.stdout.write(JSON.stringify(result)+"\n");
  if(result.errors.length)process.exitCode=1;
}finally{research.collection.close();}
