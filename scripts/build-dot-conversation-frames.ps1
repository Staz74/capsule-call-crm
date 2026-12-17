param([string]$Root = (Split-Path -Parent $PSScriptRoot), [switch]$V2Only)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$drawingReferences = @(Get-ChildItem (Join-Path $PSHOME 'ref') -Filter '*.dll' | ForEach-Object FullName) + @(([System.Drawing.Bitmap].Assembly.Location)) + @(Get-ChildItem $PSHOME -Filter 'System.Private.Windows*.dll' | ForEach-Object FullName)
Add-Type -ReferencedAssemblies $drawingReferences -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Drawing.Drawing2D;
using System.Collections.Generic;
public static class DotFrames {
  public static void Build(string source, string output, int cols, int rows) {
    using (var sheet = new Bitmap(source)) {
      int w=sheet.Width/cols, h=sheet.Height/rows;
      var cells=new List<Bitmap>(); var bounds=new List<Rectangle>();
      int maxH=0,maxW=0;
      for(int row=0;row<rows;row++) for(int col=0;col<cols;col++) {
        var cell=new Bitmap(w,h,PixelFormat.Format32bppArgb);
        using(var g=Graphics.FromImage(cell)) g.DrawImage(sheet,new Rectangle(0,0,w,h),new Rectangle(col*w,row*h,w,h),GraphicsUnit.Pixel);
        var mask=new bool[w*h];
        for(int y=0;y<h;y++) for(int x=0;x<w;x++) mask[y*w+x]=cell.GetPixel(x,y).A>=150;
        var seen=new bool[w*h]; List<int> largest=new List<int>();
        for(int i=0;i<mask.Length;i++) {
          if(!mask[i]||seen[i]) continue;
          var q=new Queue<int>(); var group=new List<int>(); q.Enqueue(i); seen[i]=true;
          while(q.Count>0) {
            int p=q.Dequeue(); group.Add(p); int x=p%w,y=p/w;
            for(int dy=-1;dy<=1;dy++) for(int dx=-1;dx<=1;dx++) {
              int xx=x+dx,yy=y+dy; if(xx<0||yy<0||xx>=w||yy>=h) continue;
              int n=yy*w+xx; if(mask[n]&&!seen[n]) {seen[n]=true;q.Enqueue(n);}
            }
          }
          if(group.Count>largest.Count) largest=group;
        }
        if(largest.Count<100) throw new Exception("Sprite not found");
        var keep=new bool[w*h]; int l=w,t=h,r=0,b=0;
        foreach(int p in largest) {
          int x=p%w,y=p/w; l=Math.Min(l,x);r=Math.Max(r,x);t=Math.Min(t,y);b=Math.Max(b,y);
          for(int dy=-2;dy<=2;dy++) for(int dx=-2;dx<=2;dx++) {
            int xx=x+dx,yy=y+dy; if(xx>=0&&yy>=0&&xx<w&&yy<h) keep[yy*w+xx]=true;
          }
        }
        for(int y=0;y<h;y++) for(int x=0;x<w;x++) {
          var c=cell.GetPixel(x,y);
          if(!keep[y*w+x] || c.A<30) cell.SetPixel(x,y,Color.Transparent);
        }
        var rect=Rectangle.FromLTRB(Math.Max(0,l-2),Math.Max(0,t-2),Math.Min(w,r+3),Math.Min(h,b+3));
        cells.Add(cell); bounds.Add(rect); maxH=Math.Max(maxH,rect.Height);maxW=Math.Max(maxW,rect.Width);
      }
      double scale=Math.Min(174.0/maxH,168.0/maxW);
      System.IO.Directory.CreateDirectory(output);
      for(int i=0;i<cells.Count;i++) {
        var rect=bounds[i]; int dw=(int)Math.Round(rect.Width*scale),dh=(int)Math.Round(rect.Height*scale);
        using(var frame=new Bitmap(200,200,PixelFormat.Format32bppArgb)) {
          using(var g=Graphics.FromImage(frame)) {
            g.Clear(Color.Transparent);g.InterpolationMode=InterpolationMode.HighQualityBicubic;
            g.DrawImage(cells[i],new Rectangle((200-dw)/2,194-dh,dw,dh),rect,GraphicsUnit.Pixel);
          }
          frame.Save(System.IO.Path.Combine(output,i.ToString("00")+".png"),ImageFormat.Png);
        }
        cells[i].Dispose();
      }
    }
  }
}
'@
$base = Join-Path $Root 'assets/hwang-choon/conversation'
if (!$V2Only) {
  [DotFrames]::Build((Join-Path $base 'sources/jump.png'), (Join-Path $base 'jump'), 6, 4)
  [DotFrames]::Build((Join-Path $base 'sources/talk.png'), (Join-Path $base 'talk'), 4, 3)
}
[DotFrames]::Build((Join-Path $base 'sources/expressions-v2.png'), (Join-Path $base 'expressions-v2'), 4, 1)
[DotFrames]::Build((Join-Path $base 'sources/jump-v2.png'), (Join-Path $base 'jump-v2'), 4, 4)
