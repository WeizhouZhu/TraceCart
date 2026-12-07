/** 前置目标只在可信 CLI 签发时传入，不允许执行中临时更改。 */
export function parseTaskGoalOptions(args: string[]) {
  const result: { targetProductId?: string; targetQuantity?: number } = {};
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index], value = args[index + 1];
    if (!value) throw new Error(`Missing value for ${name}`);
    if (name === "--target-product-id" && result.targetProductId === undefined) result.targetProductId = value;
    else if (name === "--target-quantity" && result.targetQuantity === undefined && /^[1-9][0-9]?$/.test(value)) result.targetQuantity = Number(value);
    else throw new Error(`Invalid or duplicate task option: ${name}`);
  }
  return result;
}
