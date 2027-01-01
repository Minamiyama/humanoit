// Only live figures opt out. UV baking and digit cards keep both paths.
// Edits to an enabled detail change the attributes, not the program.
export function setSkinDetails(material,feet,hands){
  const {defines}=material
  if(defines.SKIP_FOOT_DETAIL===!feet&&defines.SKIP_HAND_DETAIL===!hands)return
  defines.SKIP_FOOT_DETAIL=!feet
  defines.SKIP_HAND_DETAIL=!hands
  material.needsUpdate=true
}

const parallel='KHR_parallel_shader_compile'

// Keep the last frame while a new skin program links. Three's compileAsync
// keeps polling the material even if an edit replaces it or closes the stage.
export function skinPrograms(renderer,submit,render){
  const gl=renderer.getContext()
  if(!gl.getSupportedExtensions()?.includes(parallel))return
  let version,environment,pending,first=true
  const linked=program=>program.isReady()
  function initial(draw){
    // Three r181 enables the extension even for the contact shadow preceding
    // the skin. On Chrome/ANGLE this can prevent disk cache reuse on restart.
    // Report support during this synchronous update, enable before polling.
    const {extensions}=renderer,{has}=extensions
    extensions.has=name=>name===parallel||has.call(extensions,name)
    try{return draw()}finally{extensions.has=has}
  }
  async function wait(job){
    const deadline=performance.now()+180000
    try{
      do{
        await new Promise(resolve=>setTimeout(resolve,16))
        if(pending!==job)return
      }while(!gl.isContextLost()&&performance.now()<deadline&&!job.programs.every(linked))
    }catch(error){console.warn('Skin precompile unavailable.',error)}
    pending=null
    render()
  }
  function cancel(){
    pending=version=environment=undefined
  }
  function defer(material,lighting){
    // Reflections can finish preparing while the original program links.
    if(version===material?.version&&environment===lighting)return !!pending
    version=material?.version
    environment=lighting
    pending=null
    if(!material)return
    try{
      const programs=submit(first)
      first=false
      if(!gl.getExtension(parallel)||programs.every(linked))return false
      pending={programs}
      pending.done=wait(pending)
      return true
    }catch(error){console.warn('Skin precompile unavailable.',error)}
  }
  return {initial,defer,cancel,get ready(){return pending?.done}}
}
