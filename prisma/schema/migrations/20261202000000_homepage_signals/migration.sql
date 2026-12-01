-- Additive only: homepage signals for the product rails.
-- isFeatured = admin-curated "Featured Products" rail.
-- viewCount  = increment-on-view signal for the "Top/Trending" rail.
-- No data is rewritten; existing rows receive the column defaults.

ALTER TABLE "products" ADD COLUMN "isFeatured" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "products" ADD COLUMN "viewCount" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX "products_isFeatured_idx" ON "products"("isFeatured");
CREATE INDEX "products_viewCount_idx" ON "products"("viewCount");
