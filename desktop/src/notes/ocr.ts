import { createWorker, OEM, type Worker } from "tesseract.js";

async function withOcrWorker<T>(recognize: (worker: Worker) => Promise<T>): Promise<T> {
  const assets = new URL("./ocr/", document.baseURI);
  let worker: Worker | undefined;
  let expired = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    let rejectWorker: (reason: unknown) => void;
    const failed = new Promise<never>((_, reject) => { rejectWorker = reject; });
    const run = async () => {
      const created = await createWorker(["chi_sim", "eng"], OEM.LSTM_ONLY, {
        workerPath: new URL("worker.min.js", assets).href,
        corePath: new URL("core/", assets).href,
        langPath: new URL("lang/", assets).href,
        workerBlobURL: false,
        cacheMethod: "none",
        errorHandler: error => rejectWorker(new Error(String(error))),
      });
      if (expired) {
        await created.terminate();
        throw new Error("识别超时，请重试。");
      }
      worker = created;
      return recognize(created);
    };
    return await Promise.race([
      run(),
      failed,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("识别超时，请重试。")), 90_000);
      }),
    ]);
  } finally {
    expired = true;
    clearTimeout(timeout);
    await worker?.terminate();
  }
}


export function recognizeImage(image: string): Promise<string> {
  return withOcrWorker(async worker => {
    const text = (await worker.recognize(image)).data.text;
    // OCR may insert a space between two Chinese words on the same line.
    if (!text.trim()) return "";
    return text.replace(/(\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, "$1").replace(/[\r\n]+$/, "");
  });
}

export function recognizeImageLayout(image: string) {
  return withOcrWorker(async worker => {
    const { data } = await worker.recognize(image, {}, { blocks: true });
    if (!Array.isArray(data.blocks)) {
      if (!data.text.trim()) return [];
      throw new Error("无法读取图片中的文字位置。");
    }
    return data.blocks.flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines));
  });
}
