// Prevent publishing an incorrectly labelled native binary (e.g. Rosetta builds).
const fs=require('node:fs');
function assertNative(file,target){
    const b=fs.readFileSync(file);
    const arm=target.endsWith('-arm64');
    let good=false;
    if(b.length>=64){
        if(target.startsWith('linux-')){
            good=b.subarray(0,4).equals(Buffer.from([0x7f,0x45,0x4c,0x46]))&&b[4]===2&&b[5]===1&&b.readUInt16LE(18)===(arm?183:62);
        }else if(target.startsWith('win32-')){
            const offset=b.readUInt32LE(0x3c);
            good=b[0]===0x4d&&b[1]===0x5a&&offset<=b.length-6&&b.readUInt32LE(offset)===0x4550&&b.readUInt16LE(offset+4)===(arm?0xaa64:0x8664);
        }else if(target.startsWith('darwin-')){
            good=b.readUInt32LE(0)===0xfeedfacf&&b.readUInt32LE(4)===(arm?0x0100000c:0x01000007);
        }
    }
    if(!good)throw Error('Native binary format/architecture does not match '+target+': '+file);
}
module.exports={assertNative};
