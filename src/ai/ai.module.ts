import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module';
import { AiController } from './ai.controller';
import { OpenAiImagesService } from './openai-images.service';

@Module({
  imports: [FilesModule],
  controllers: [AiController],
  providers: [OpenAiImagesService],
})
export class AiModule {}
