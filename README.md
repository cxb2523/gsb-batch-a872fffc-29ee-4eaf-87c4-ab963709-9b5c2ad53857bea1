# WebGL2 Boxel Thing

By [Mr Speaker](https://www.mrspeaker.net). It's a voxel-boxel-o-rama! [Test it out in browser](https://mrspeaker.github.io/webgl2-voxels) (Requires WebGL2 support).

[![webgl2 voxels](https://user-images.githubusercontent.com/129330/37849134-edc55686-2eac-11e8-88e4-317d98fc3b9c.png)](https://mrspeaker.github.io/webgl2-voxels)

There's no goal - just rendering some chunks (with some ambient occlusion). Pressing "E" will regenerate with different noise settings. Some of them are pretty cool.

This experiment inspired by the excellent [SketchpunkLabs WebGL2 series](https://www.youtube.com/channel/UCSnyjB_8iVxi2ZAfn_1L6tA). It's a great series.

* WASD move (or ZQSD for france)
* SPACE jump (hold to "fly")
* E create new world (or sit in portal!)
* Left click: add block
* Shift click: delete block
* Right click: destructo mode!

## World rebuilds

Pressing **E** regenerates the whole terrain. Each rebuild:

* samples all chunks' cell data first, paints the portal frame, then rebuilds
  every chunk mesh once, stamped with the new generation;
* meshes with neighbour-aware face culling and ambient occlusion, so chunk
  borders show no brightness step and there is no hole along the world edge;
* disposes the previous mesh's VAO/buffers before allocating new ones, so GPU
  memory returns to a steady level instead of growing with every rebuild.

Run `node test/harness/run.mjs . accept` for a browser check of these
behaviours (see `test/harness/README.md`).
