package rv.api;

import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Iterator;

import javax.imageio.ImageIO;
import javax.imageio.ImageReadParam;
import javax.imageio.ImageReader;
import javax.imageio.stream.ImageInputStream;

/**
 * The preview of an image: a JPEG, its longer side at most a given size. A big image (an X-ray of 6000 px) is read
 * only every n-th pixel (subsampling): never whole in the memory.
 */
final class Thumb {
    private Thumb() {
    }

    /** the JPEG, or null: not an image ImageIO reads */
    static byte[] of(InputStream content, int size) throws IOException {
        try (ImageInputStream iis = ImageIO.createImageInputStream(content)) {
            if (iis == null) {
                return null;
            }
            Iterator<ImageReader> it = ImageIO.getImageReaders(iis);
            if (!it.hasNext()) {
                return null;
            }
            ImageReader reader = it.next();
            try {
                reader.setInput(iis, true, true);
                int w = reader.getWidth(0);
                int h = reader.getHeight(0);
                if (w <= 0 || h <= 0) {
                    return null;
                }
                ImageReadParam param = reader.getDefaultReadParam();
                int step = Math.max(1, Math.max(w, h) / (size * 2));      // (twice the size: then smoothly down)
                param.setSourceSubsampling(step, step, 0, 0);
                BufferedImage src = reader.read(0, param);
                double k = Math.min(1.0, (double) size / Math.max(src.getWidth(), src.getHeight()));
                int tw = Math.max(1, (int) Math.round(src.getWidth() * k));
                int th = Math.max(1, (int) Math.round(src.getHeight() * k));
                BufferedImage out = new BufferedImage(tw, th, BufferedImage.TYPE_INT_RGB);
                Graphics2D g = out.createGraphics();
                try {
                    g.setColor(Color.WHITE);                        // (a transparent PNG: on white)
                    g.fillRect(0, 0, tw, th);
                    g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
                    g.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY);
                    g.drawImage(src, 0, 0, tw, th, null);
                } finally {
                    g.dispose();
                }
                ByteArrayOutputStream b = new ByteArrayOutputStream();
                return ImageIO.write(out, "jpeg", b) ? b.toByteArray() : null;
            } finally {
                reader.dispose();
            }
        }
    }
}
