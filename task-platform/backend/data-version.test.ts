import { describe,expect,it } from "vitest";
import { DATA_VERSION } from "../../contracts/data-version";
import { createTaskDefinitions } from "./scenarios";
const {issueTask}=createTaskDefinitions({siteBuild:"site",catalogHash:"catalog",targetProductId:"target",comparisonCategoryId:"computing",purchaseCategoryId:"home"});
describe("independent data and task versions",()=>{
 it("keeps data version independent of tasks, targets and model configuration",()=>{
  for(const scenarioId of ["purchase","coupon","compare"] as const){
   const task=issueTask({label:"ai",sourceSubtype:"ai.visual_gui",scenarioId,batchId:"v2",actorMetadata:{modelName:"different-model"}});
   expect(DATA_VERSION).toBe(2);expect(task).not.toHaveProperty("dataVersion");expect(task).not.toHaveProperty("collectorVersion");expect(task.taskVersion).toBeTruthy();
  }
 });
});
