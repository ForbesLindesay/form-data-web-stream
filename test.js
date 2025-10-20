import { PassThrough, Readable } from "stream"
import FormData from "form-data"
import FormDataWebStream from "./dist/index.js"

function makeVeryLongStream() {
  let remaining = 1024
  return new ReadableStream({
    pull(controller) {
      if (remaining-- <= 0) {
        controller.close()
        return
      }
      controller.enqueue("Hello world!\n")
    },
  }).pipeThrough(new TextEncoderStream())
}

const data = new FormDataWebStream()
data.appendString("field1", "value1")
data.appendStream("file1", makeVeryLongStream(), {
  filename: "example.txt",
  contentType: "text/plain",
})

const expected = new FormData()
expected.setBoundary(data.getContentTypeHeader().split("boundary=")[1])
expected.append("field1", "value1")
expected.append("file1", Readable.fromWeb(makeVeryLongStream()), {
  filename: "example.txt",
  contentType: "text/plain",
})

async function gather(stream) {
  let result = ""
  await stream.pipeThrough(new TextDecoderStream()).pipeTo(
    new WritableStream({
      write(chunk) {
        result += chunk
      },
    })
  )
  return result
}

console.log(data.getContentTypeHeader() === expected.getHeaders()["content-type"])
console.log(
  (await gather(data.toStream())) ===
    (await gather(Readable.toWeb(expected.pipe(new PassThrough()))))
)
