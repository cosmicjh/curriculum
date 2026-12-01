const encoder=new TextEncoder();
const crcTable=Uint32Array.from({length:256},(_,index)=>{
  let crc=index;
  for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  return crc;
});

// XLSX files here fit in a ZIP without compression or ZIP64.
export function storedZip(files){
  const entries=files.map(([path,xml])=>{
    const name=encoder.encode(path),data=encoder.encode(xml);
    let crc=0xffffffff;
    for(const byte of data)crc=(crc>>>8)^crcTable[(crc^byte)&0xff];
    return {name,data,crc:crc^0xffffffff,offset:0};
  });
  const dataSize=entries.reduce((size,{name,data})=>size+30+name.length+data.length,0);
  const directorySize=entries.reduce((size,{name})=>size+46+name.length,0);
  const bytes=new Uint8Array(dataSize+directorySize+22);
  const view=new DataView(bytes.buffer);
  let offset=0;
  const u16=value=>{view.setUint16(offset,value,true);offset+=2;};
  const u32=value=>{view.setUint32(offset,value,true);offset+=4;};
  const copy=value=>{bytes.set(value,offset);offset+=value.length;};
  function entryFields({name,data,crc}){
    u16(20); // Version needed
    u16(0x800);u16(0); // UTF-8, stored
    u16(0);u16(0x21); // 1980-01-01
    u32(crc);u32(data.length);u32(data.length);
    u16(name.length);u16(0);
  }
  for(const entry of entries){
    entry.offset=offset;
    u32(0x04034b50);entryFields(entry);copy(entry.name);copy(entry.data);
  }
  for(const entry of entries){
    u32(0x02014b50);u16(20);entryFields(entry);
    u16(0);u16(0);u16(0);u32(0);u32(entry.offset);copy(entry.name);
  }
  u32(0x06054b50);u16(0);u16(0);
  u16(entries.length);u16(entries.length);u32(directorySize);u32(dataSize);u16(0);
  return bytes;
}
