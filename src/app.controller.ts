import {
  Body,
  Controller,
  Get,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { AppService } from './app.service';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  @Get('api/health')
  getHealth() {
    return this.appService.getHealth();
  }

  @Get('api/transcribe')
  transcribeMethodNotAllowed(@Res() res: Response) {
    return res.status(405).json({
      error: 'Use POST /api/transcribe to send audio for transcription.',
    });
  }

  @Post('api/transcribe')
  async handleTranscribe(@Body() body: any, @Res() res: Response) {
    try {
      const data = await this.appService.transcribeAudio(body);

      return res.json({
        success: true,
        data,
      });
    } catch (error: any) {
      return res.status(500).json({
        error: error?.message || 'Erro ao processar e transcrever o arquivo de áudio.',
      });
    }
  }

  @Get('api/refine')
  refineMethodNotAllowed(@Res() res: Response) {
    return res.status(405).json({
      error: 'Use POST /api/refine to refine transcription text.',
    });
  }

  @Post('api/refine')
  async handleRefine(@Body() body: any, @Res() res: Response) {
    try {
      const result = await this.appService.refineText(body);

      return res.json({
        success: true,
        result,
      });
    } catch (error: any) {
      return res.status(500).json({
        error: error?.message || 'Erro ao refinar a transcrição.',
      });
    }
  }
}