/** Error metrics, where lower is better; every other metric the runtime reports is better when higher. */
export const lowerIsBetter = new Set(["mae", "rmse", "mse"]);

/** Which way a metric improves, in the pages' words. Takes a metric key or the name a result uses ("RMSE"). */
export function betterDirection(metric: string) {
	return lowerIsBetter.has(metric.toLowerCase())
		? "lower is better"
		: "higher is better";
}
