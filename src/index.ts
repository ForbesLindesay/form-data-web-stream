const encoder = new TextEncoder()
const LINE_BREAK = "\r\n"
const LINE_BREAK_CHUNK = encoder.encode(LINE_BREAK)

/**
 * We use this interface to ensure our ReadableStream input types are
 * compatible with both the global ReadableStream and the import from
 * "stream/web" in node.js
 */
export interface ReadableStreamLike {
  getReader(): ReadableStreamDefaultReaderLike
}
export interface ReadableStreamDefaultReaderLike {
  read(): Promise<
    | { readonly done: true; readonly value?: Uint8Array | undefined }
    | { readonly done: false; readonly value: Uint8Array }
  >
  cancel(reason: unknown): void
}

export interface FormDataStreamOptions {
  /**
   * Allows overriding the default boundary generator, mostly useful for testing.
   */
  boundary?: string
}

export interface AppendOptions {
  /**
   * custom header specified (as string)?
   * it becomes responsible for boundary
   * (e.g. to handle extra CRLFs on .NET servers)
   */
  header?: string | Record<string, string | string[] | null>

  /**
   * The content-type, must be specified if the value is not a string
   */
  contentType?: string

  /**
   * Optional filename to include in the Content-Disposition for this field
   */
  filename?: string
}

export interface AppendStreamOptions extends AppendOptions {
  /**
   * Must be specified in appendStream calls if you want to later call getByteLength()
   */
  byteLength?: number
}

/**
 * This generates a 50 character boundary similar to those used by Firefox.
 *
 * They are optimized for boyer-moore parsing.
 */
function generateBoundary(): string {
  return `--------------------------${toHex(crypto.getRandomValues(new Uint8Array(12)))}`
}

function toHex(bytes: Uint8Array) {
  return Array.from(bytes)
    .map(b => b.toString(16).padStart(2, "0"))
    .join("")
}

/**
 * Create readable "multipart/form-data" streams.
 *
 * Can be used to submit forms and file uploads to other web applications.
 */
export class FormDataWebStream {
  private readonly _boundary: string
  private readonly _fields: Field[] = []
  private _hasByteLength: boolean = true
  constructor(options?: FormDataStreamOptions) {
    this._boundary = options?.boundary ?? generateBoundary()
  }

  private _append(
    field: string,
    body: ReadableStreamDefaultReaderLike,
    bodyLength: number,
    options: AppendOptions | undefined
  ) {
    this._fields.push(new Field(field, this._boundary, body, bodyLength, options))
  }

  public hasByteLength(): boolean {
    return this._hasByteLength
  }

  public getByteLength(): number {
    if (!this._hasByteLength) {
      throw new Error("One more more calls to appendStream did not specify byteLength")
    }
    let length = 0
    this._fields.forEach((field, i) => {
      length += field.header.byteLength
      length += field.bodyLength
      length += getMultiPartFooter(
        this._boundary,
        i === this._fields.length - 1
      ).byteLength
    })
    return length
  }

  public getContentTypeHeader(): string {
    return `multipart/form-data; boundary=${this._boundary}`
  }

  public toStream(): ReadableStream<Uint8Array> {
    return new FormDataFieldStream(this._boundary, this._fields)
  }

  public appendData(field: string, value: Uint8Array, options?: AppendOptions): void {
    this._append(field, new ValueFieldBody(value), value.byteLength, options)
  }

  public appendString(field: string, value: string, options?: AppendOptions): void {
    this.appendData(field, encoder.encode(value), options)
  }

  public appendStream(
    field: string,
    value: ReadableStreamLike,
    options?: AppendStreamOptions
  ): void {
    if (options?.byteLength == null) {
      this._hasByteLength = false
    }
    this._append(field, value.getReader(), options?.byteLength ?? 0, options)
  }
}
export default FormDataWebStream

class Field {
  public readonly header: Uint8Array
  public readonly body: ReadableStreamDefaultReaderLike
  public readonly bodyLength: number
  constructor(
    field: string,
    boundary: string,
    body: ReadableStreamDefaultReaderLike,
    bodyLength: number,
    options: AppendOptions | undefined
  ) {
    this.header = encoder.encode(getMultiPartHeader(field, boundary, options))
    this.body = body
    this.bodyLength = bodyLength
  }
}

class ValueFieldBody implements ReadableStreamDefaultReaderLike {
  private readonly _value: Promise<{ done: true; value: Uint8Array }>
  constructor(value: Uint8Array) {
    this._value = Promise.resolve({ done: true, value })
  }
  read() {
    return this._value
  }
  cancel(_reason: unknown) {}
}

class FormDataFieldStream extends ReadableStream<Uint8Array> {
  constructor(boundary: string, fields: Field[]) {
    const queue = fields.reverse()
    let current: Field | undefined
    let isCancelled = false
    super({
      async pull(controller) {
        if (current) {
          const { done, value } = await current.body.read()
          if (isCancelled) return
          if (value !== undefined) {
            controller.enqueue(value)
          }
          if (done) {
            controller.enqueue(getMultiPartFooter(boundary, queue.length === 0))
            current = undefined
          }
        } else {
          current = queue.pop()
          if (current) {
            controller.enqueue(current.header)
          } else {
            controller.close()
          }
        }
      },
      cancel(reason) {
        isCancelled = true
        if (current) current.body.cancel(reason)
        for (const field of queue) {
          field.body.cancel(reason)
        }
      },
    })
  }
}

function getMultiPartHeader(
  field: string,
  boundary: string,
  options?: AppendOptions
): string {
  if (typeof options?.header === "string") return options.header

  const headers = {
    // add custom disposition as third element or keep it two elements if not
    "Content-Disposition": ["form-data", 'name="' + field + '"'].concat(
      options?.filename ? ['filename="' + options.filename + '"'] : []
    ),
    // if no content type. allow it to be empty array
    "Content-Type": options?.contentType ? [options.contentType] : [],
    ...(options?.header || {}),
  }

  let contents = ""
  for (const [prop, header] of Object.entries(headers)) {
    // skip nullish headers.
    if (header == null) {
      continue // eslint-disable-line no-restricted-syntax, no-continue
    }

    // convert all headers to arrays.
    const headerArray = Array.isArray(header) ? header : [header]

    // add non-empty headers.
    if (headerArray.length) {
      contents += prop + ": " + headerArray.join("; ") + LINE_BREAK
    }
  }

  return "--" + boundary + LINE_BREAK + contents + LINE_BREAK
}

function getMultiPartFooter(boundary: string, isLast: boolean): Uint8Array {
  if (!isLast) return LINE_BREAK_CHUNK
  return encoder.encode(LINE_BREAK + "--" + boundary + "--" + LINE_BREAK)
}
