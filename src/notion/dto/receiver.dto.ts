import { StringOption } from 'necord';

export class ReceiverDto {
  @StringOption({
    name: 'email',
    description: 'Email address that receives the weekly digest',
    required: true,
  })
  public readonly email!: string;
}
