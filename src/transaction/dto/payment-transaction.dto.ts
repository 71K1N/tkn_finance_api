import { IsDate, IsNumber, IsOptional, IsPositive } from 'class-validator';
import { ToZonedDate } from '../../common/date/zoned-date.transform';

export class PaymentTransactionDto {
  @ToZonedDate()
  @IsDate()
  @IsOptional()
  payment_date?: Date;

  @IsNumber()
  @IsPositive()
  paid_amount: number;
}
