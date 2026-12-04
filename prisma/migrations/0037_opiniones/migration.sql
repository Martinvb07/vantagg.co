-- Opiniones de los clientes: una calificación (1 a 5 estrellas) y un comentario opcional por pedido entregado.
-- Tabla nueva; no toca pedidos ni pagos.
-- CreateTable
CREATE TABLE `Review` (
    `id` VARCHAR(191) NOT NULL,
    `orderId` VARCHAR(191) NOT NULL,
    `rating` INTEGER NOT NULL,
    `comment` VARCHAR(300) NULL,
    `name` VARCHAR(40) NOT NULL,
    `status` ENUM('PUBLISHED', 'PENDING', 'HIDDEN') NOT NULL DEFAULT 'PENDING',
    `flag` VARCHAR(40) NULL,
    `reply` VARCHAR(400) NULL,
    `repliedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Review_orderId_key`(`orderId`),
    INDEX `Review_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Review` ADD CONSTRAINT `Review_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

