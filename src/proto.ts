const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// --- Low-level Protobuf Wire Format helpers ---

class ProtoWriter {
  private chunks: Uint8Array[] = [];

  writeVarint(value: number | bigint): void {
    let v = typeof value === 'bigint' ? BigInt.asUintN(64, value) : BigInt.asUintN(64, BigInt(value));
    const bytes: number[] = [];
    while (v >= 0x80n) {
      bytes.push(Number((v & 0x7fn) | 0x80n));
      v >>= 7n;
    }
    bytes.push(Number(v));
    this.chunks.push(new Uint8Array(bytes));
  }

  writeTag(fieldNumber: number, wireType: number): void {
    this.writeVarint((fieldNumber << 3) | wireType);
  }

  writeBytes(bytes: Uint8Array): void {
    this.writeVarint(bytes.byteLength);
    this.chunks.push(bytes);
  }

  writeStringField(fieldNumber: number, value: string): void {
    if (!value) return;
    this.writeTag(fieldNumber, 2);
    this.writeBytes(textEncoder.encode(value));
  }

  writeInt32Field(fieldNumber: number, value: number): void {
    if (value === 0) return;
    this.writeTag(fieldNumber, 0);
    this.writeVarint(value);
  }

  writeInt64Field(fieldNumber: number, value: bigint | number): void {
    const v = typeof value === 'bigint' ? value : BigInt(Math.trunc(value));
    if (v === 0n) return;
    this.writeTag(fieldNumber, 0);
    this.writeVarint(v);
  }

  writeBoolField(fieldNumber: number, value: boolean): void {
    if (!value) return;
    this.writeTag(fieldNumber, 0);
    this.writeVarint(1);
  }

  writeMessageField(fieldNumber: number, encoded: Uint8Array): void {
    this.writeTag(fieldNumber, 2);
    this.writeBytes(encoded);
  }

  toUint8Array(): Uint8Array {
    let total = 0;
    for (const c of this.chunks) total += c.byteLength;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of this.chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  }
}

class ProtoReader {
  private pos = 0;
  constructor(private readonly buf: Uint8Array) {}

  get eof(): boolean {
    return this.pos >= this.buf.byteLength;
  }

  readVarint(): bigint {
    let result = 0n;
    let shift = 0n;
    while (this.pos < this.buf.byteLength) {
      const b = this.buf[this.pos++];
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) {
        return result;
      }
      shift += 7n;
      if (shift > 63n) {
        throw new Error('Protobuf varint overflow');
      }
    }
    throw new Error('Truncated protobuf varint');
  }

  readTag(): { fieldNumber: number; wireType: number } {
    const tag = Number(this.readVarint());
    return { fieldNumber: tag >>> 3, wireType: tag & 0x07 };
  }

  readBytes(): Uint8Array {
    const len = Number(this.readVarint());
    if (len < 0 || this.pos + len > this.buf.byteLength) {
      throw new Error('Truncated protobuf length-delimited field');
    }
    const slice = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return slice;
  }

  readString(): string {
    return textDecoder.decode(this.readBytes());
  }

  skipField(wireType: number): void {
    switch (wireType) {
      case 0: // varint
        this.readVarint();
        break;
      case 1: // 64-bit
        if (this.pos + 8 > this.buf.byteLength) throw new Error('Truncated 64-bit field');
        this.pos += 8;
        break;
      case 2: // length-delimited
        this.readBytes();
        break;
      case 5: // 32-bit
        if (this.pos + 4 > this.buf.byteLength) throw new Error('Truncated 32-bit field');
        this.pos += 4;
        break;
      default:
        throw new Error(`Unsupported protobuf wire type: ${wireType}`);
    }
  }
}

// --- Message Interfaces matching gtransagent.proto ---

export interface UsabilityCheckRequest {
  ct: bigint;
  engineCode: string;
}

export interface UsabilityCheckResponse {
  ct: bigint;
  at: bigint;
  result: boolean;
}

export interface AgentInfoRequest {
  clientVersion: bigint;
  plaintext: string;
  ciphertext: string;
}

export interface TranslateEngine {
  code: string;
  name: string;
}

export interface AgentInfoResponse {
  agentVersionNumber: bigint;
  agentVersion: string;
  engines: TranslateEngine[];
  keyVerificationResult: boolean;
}

export interface Glossary {
  srcWords: string;
  targetWords: string;
}

export interface InputItem {
  id: number;
  input: string;
  glossaryList: Glossary[];
  glossaryIgnoreCase: boolean;
}

export interface LangItem {
  inputLang: string;
  inputItemList: InputItem[];
}

export interface TranslateRequest {
  requestId: string;
  targetLang: string;
  engineCode: string;
  inputDataList: string[];
  isAutoTrans: boolean;
  sourceLang: string;
  isSourceLanguageUserSetToAuto: boolean;
  previousTranslationInputs: string[];
  customPrompt: string;
}

export interface ResultItem {
  id: number;
  result: string;
}

export interface TranslateResponse {
  requestId: string;
  outputDataList: string[];
  isAllItemTransFinished: boolean;
}

// --- Decoders ---

export function decodeUsabilityCheckRequest(data: Uint8Array): UsabilityCheckRequest {
  const r = new ProtoReader(data);
  const out: UsabilityCheckRequest = { ct: 0n, engineCode: '' };
  while (!r.eof) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === 0) out.ct = r.readVarint();
    else if (fieldNumber === 2 && wireType === 2) out.engineCode = r.readString();
    else r.skipField(wireType);
  }
  return out;
}

export function decodeAgentInfoRequest(data: Uint8Array): AgentInfoRequest {
  const r = new ProtoReader(data);
  const out: AgentInfoRequest = { clientVersion: 0n, plaintext: '', ciphertext: '' };
  while (!r.eof) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === 0) out.clientVersion = r.readVarint();
    else if (fieldNumber === 2 && wireType === 2) out.plaintext = r.readString();
    else if (fieldNumber === 3 && wireType === 2) out.ciphertext = r.readString();
    else r.skipField(wireType);
  }
  return out;
}

function decodeGlossary(data: Uint8Array): Glossary {
  const r = new ProtoReader(data);
  const out: Glossary = { srcWords: '', targetWords: '' };
  while (!r.eof) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === 2) out.srcWords = r.readString();
    else if (fieldNumber === 2 && wireType === 2) out.targetWords = r.readString();
    else r.skipField(wireType);
  }
  return out;
}

function decodeInputItem(data: Uint8Array): InputItem {
  const r = new ProtoReader(data);
  const out: InputItem = { id: 0, input: '', glossaryList: [], glossaryIgnoreCase: false };
  while (!r.eof) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === 0) out.id = Number(BigInt.asIntN(32, r.readVarint()));
    else if (fieldNumber === 2 && wireType === 2) out.input = r.readString();
    else if (fieldNumber === 3 && wireType === 2) out.glossaryList.push(decodeGlossary(r.readBytes()));
    else if (fieldNumber === 4 && wireType === 0) out.glossaryIgnoreCase = r.readVarint() !== 0n;
    else r.skipField(wireType);
  }
  return out;
}

export function decodeLangItem(data: Uint8Array): LangItem {
  const r = new ProtoReader(data);
  const out: LangItem = { inputLang: '', inputItemList: [] };
  while (!r.eof) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === 2) out.inputLang = r.readString();
    else if (fieldNumber === 2 && wireType === 2) out.inputItemList.push(decodeInputItem(r.readBytes()));
    else r.skipField(wireType);
  }
  return out;
}

export function decodeTranslateRequest(data: Uint8Array): TranslateRequest {
  const r = new ProtoReader(data);
  const out: TranslateRequest = {
    requestId: '',
    targetLang: '',
    engineCode: '',
    inputDataList: [],
    isAutoTrans: false,
    sourceLang: '',
    isSourceLanguageUserSetToAuto: false,
    previousTranslationInputs: [],
    customPrompt: '',
  };
  while (!r.eof) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === 2) out.requestId = r.readString();
    else if (fieldNumber === 2 && wireType === 2) out.targetLang = r.readString();
    else if (fieldNumber === 3 && wireType === 2) out.engineCode = r.readString();
    else if (fieldNumber === 4 && wireType === 2) out.inputDataList.push(r.readString());
    else if (fieldNumber === 5 && wireType === 0) out.isAutoTrans = r.readVarint() !== 0n;
    else if (fieldNumber === 6 && wireType === 2) out.sourceLang = r.readString();
    else if (fieldNumber === 7 && wireType === 0) out.isSourceLanguageUserSetToAuto = r.readVarint() !== 0n;
    else if (fieldNumber === 8 && wireType === 2) out.previousTranslationInputs.push(r.readString());
    else if (fieldNumber === 9 && wireType === 2) out.customPrompt = r.readString();
    else r.skipField(wireType);
  }
  return out;
}

export function decodeResultItem(data: Uint8Array): ResultItem {
  const r = new ProtoReader(data);
  const out: ResultItem = { id: 0, result: '' };
  while (!r.eof) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === 0) out.id = Number(BigInt.asIntN(32, r.readVarint()));
    else if (fieldNumber === 2 && wireType === 2) out.result = r.readString();
    else r.skipField(wireType);
  }
  return out;
}

// --- Encoders ---

export function encodeUsabilityCheckResponse(msg: UsabilityCheckResponse): Uint8Array {
  const w = new ProtoWriter();
  w.writeInt64Field(1, msg.ct);
  w.writeInt64Field(2, msg.at);
  w.writeBoolField(3, msg.result);
  return w.toUint8Array();
}

export function encodeTranslateEngine(msg: TranslateEngine): Uint8Array {
  const w = new ProtoWriter();
  w.writeStringField(1, msg.code);
  w.writeStringField(2, msg.name);
  return w.toUint8Array();
}

export function encodeAgentInfoResponse(msg: AgentInfoResponse): Uint8Array {
  const w = new ProtoWriter();
  w.writeInt64Field(1, msg.agentVersionNumber);
  w.writeStringField(2, msg.agentVersion);
  for (const engine of msg.engines) {
    w.writeMessageField(3, encodeTranslateEngine(engine));
  }
  w.writeBoolField(4, msg.keyVerificationResult);
  return w.toUint8Array();
}

export function encodeResultItem(msg: ResultItem): Uint8Array {
  const w = new ProtoWriter();
  w.writeInt32Field(1, msg.id);
  w.writeStringField(2, msg.result);
  return w.toUint8Array();
}

export function encodeTranslateResponse(msg: TranslateResponse): Uint8Array {
  const w = new ProtoWriter();
  w.writeStringField(1, msg.requestId);
  for (const item of msg.outputDataList) {
    w.writeStringField(2, item);
  }
  w.writeBoolField(3, msg.isAllItemTransFinished);
  return w.toUint8Array();
}

export function encodeLangItem(msg: LangItem): Uint8Array {
  const w = new ProtoWriter();
  w.writeStringField(1, msg.inputLang);
  for (const item of msg.inputItemList) {
    const iw = new ProtoWriter();
    iw.writeInt32Field(1, item.id);
    iw.writeStringField(2, item.input);
    for (const g of item.glossaryList) {
      const gw = new ProtoWriter();
      gw.writeStringField(1, g.srcWords);
      gw.writeStringField(2, g.targetWords);
      iw.writeMessageField(3, gw.toUint8Array());
    }
    iw.writeBoolField(4, item.glossaryIgnoreCase);
    w.writeMessageField(2, iw.toUint8Array());
  }
  return w.toUint8Array();
}

export function encodeAgentInfoRequest(msg: AgentInfoRequest): Uint8Array {
  const w = new ProtoWriter();
  w.writeInt64Field(1, msg.clientVersion);
  w.writeStringField(2, msg.plaintext);
  w.writeStringField(3, msg.ciphertext);
  return w.toUint8Array();
}

export function encodeUsabilityCheckRequest(msg: UsabilityCheckRequest): Uint8Array {
  const w = new ProtoWriter();
  w.writeInt64Field(1, msg.ct);
  w.writeStringField(2, msg.engineCode);
  return w.toUint8Array();
}

export function encodeTranslateRequest(msg: TranslateRequest): Uint8Array {
  const w = new ProtoWriter();
  w.writeStringField(1, msg.requestId);
  w.writeStringField(2, msg.targetLang);
  w.writeStringField(3, msg.engineCode);
  for (const item of msg.inputDataList) {
    w.writeStringField(4, item);
  }
  w.writeBoolField(5, msg.isAutoTrans);
  w.writeStringField(6, msg.sourceLang);
  w.writeBoolField(7, msg.isSourceLanguageUserSetToAuto);
  for (const prev of msg.previousTranslationInputs) {
    w.writeStringField(8, prev);
  }
  w.writeStringField(9, msg.customPrompt);
  return w.toUint8Array();
}

export function decodeAgentInfoResponse(data: Uint8Array): AgentInfoResponse {
  const r = new ProtoReader(data);
  const out: AgentInfoResponse = {
    agentVersionNumber: 0n,
    agentVersion: '',
    engines: [],
    keyVerificationResult: false,
  };
  while (!r.eof) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === 0) out.agentVersionNumber = r.readVarint();
    else if (fieldNumber === 2 && wireType === 2) out.agentVersion = r.readString();
    else if (fieldNumber === 3 && wireType === 2) {
      const er = new ProtoReader(r.readBytes());
      const eng: TranslateEngine = { code: '', name: '' };
      while (!er.eof) {
        const t = er.readTag();
        if (t.fieldNumber === 1 && t.wireType === 2) eng.code = er.readString();
        else if (t.fieldNumber === 2 && t.wireType === 2) eng.name = er.readString();
        else er.skipField(t.wireType);
      }
      out.engines.push(eng);
    } else if (fieldNumber === 4 && wireType === 0) out.keyVerificationResult = r.readVarint() !== 0n;
    else r.skipField(wireType);
  }
  return out;
}

export function decodeTranslateResponse(data: Uint8Array): TranslateResponse {
  const r = new ProtoReader(data);
  const out: TranslateResponse = {
    requestId: '',
    outputDataList: [],
    isAllItemTransFinished: false,
  };
  while (!r.eof) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === 2) out.requestId = r.readString();
    else if (fieldNumber === 2 && wireType === 2) out.outputDataList.push(r.readString());
    else if (fieldNumber === 3 && wireType === 0) out.isAllItemTransFinished = r.readVarint() !== 0n;
    else r.skipField(wireType);
  }
  return out;
}

export function decodeUsabilityCheckResponse(data: Uint8Array): UsabilityCheckResponse {
  const r = new ProtoReader(data);
  const out: UsabilityCheckResponse = { ct: 0n, at: 0n, result: false };
  while (!r.eof) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === 0) out.ct = r.readVarint();
    else if (fieldNumber === 2 && wireType === 0) out.at = r.readVarint();
    else if (fieldNumber === 3 && wireType === 0) out.result = r.readVarint() !== 0n;
    else r.skipField(wireType);
  }
  return out;
}

/** HealthCheckResponse { 1: ServingStatus status (1 = SERVING) } */
export function encodeHealthCheckResponse(serving: boolean): Uint8Array {
  const w = new ProtoWriter();
  w.writeInt32Field(1, serving ? 1 : 2);
  return w.toUint8Array();
}
